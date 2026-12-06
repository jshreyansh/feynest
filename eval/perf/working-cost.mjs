#!/usr/bin/env node
// What does Feynest's window cost while an agent is working?
//
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
//     -u CLAUDECODE node eval/perf/working-cost.mjs
//
// Seen 4 Dec 2026 in the installed app: idle, the window process used ~4.5% CPU;
// while only the manager chat was working (no text streaming) it used ~50%,
// the GPU process ~40% and macOS's WindowServer ~40%.
//
// Isolated like eval/manager-notices/e2e.mjs: a dev app from this checkout under
// ~/Library/Caches/feynest-cm-e2e/perf/<run>/ with its own HOME, user data and
// repository, and the fake `claude` from that test (a turn stays open while its
// hold file exists). It measures CPU per Chromium process over fixed windows
// (SystemInfo.getProcessInfo) in phases: idle, one chat working, and the same
// with animations or blur switched off by injected CSS, to find what costs.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { wait, until, freePort, evaluate } from "../../tests/browser-e2e/lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const FAKE_CLAUDE = path.join(ROOT, "eval", "manager-notices", "fake-claude.mjs");
const RUN = process.env.E2E_RUN ?? path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e", "perf", `run-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const WINDOW_MS = Number(process.env.PERF_WINDOW_MS ?? 15_000);
const home = path.join(RUN, "home");
const userData = path.join(RUN, "userdata");
const repo = path.join(RUN, "work", "harbor");
const logs = path.join(RUN, "logs");
const fake = path.join(RUN, "fake");
const feynestDir = path.join(home, ".feynest-dev");
for (const d of [home, userData, repo, logs, fake]) fs.mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(FEYNEST_(PORT_FILE|SOCKET|TERMINAL_ID|TERMINAL_TOKEN|API_URL|TOKEN))$|^CLAUDECODE$|^CLAUDE_CODE_/.test(k)) delete process.env[k];

const bin = path.join(home, ".local", "bin");
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nFAKE_CLAUDE_DIR=${JSON.stringify(fake)} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE_CLAUDE)} "$@"\n`, { mode: 0o755 });
for (const rc of [".zshenv", ".zshrc", ".zprofile", ".bash_profile"]) fs.writeFileSync(path.join(home, rc), `export PATH=${JSON.stringify(bin)}:"$PATH"\n`);
const realLocalBin = path.join(os.homedir(), ".local", "bin");
const PATH = [bin, ...String(process.env.PATH).split(":").filter((p) => p && p !== realLocalBin)].join(":");

let app = null, vitePort, cdpPort, conn;
const ui = (expr) => evaluate(cdpPort, `:${vitePort}`, expr);
async function launch(label) {
  vitePort = await freePort();
  cdpPort = await freePort();
  const env = { ...process.env, PATH, HOME: home, FEYNEST_DEV_USER_DATA: userData, FEYNEST_SKIP_LOCK: "1", FEYNEST_DEV_UI_CDP_PORT: String(cdpPort) };
  app = spawn("npx", ["vite", "--port", String(vitePort), "--strictPort"], { cwd: ROOT, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
  const logFile = path.join(logs, `app-${label}.log`);
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => fs.appendFileSync(logFile, d));
  const portFile = path.join(feynestDir, "port");
  try { fs.rmSync(portFile); } catch {}
  await until("Feynest's window", async () => { try { return (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).some((t) => t.url.includes(`:${vitePort}`)); } catch { return false; } }, 240_000, 1000);
  await until("Feynest's API", () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").trim().split("\n").length >= 3, 90_000);
  await until("the app to be ready", () => ui("!!window.__tcApi && typeof window.__tcApi.getProjects === 'function'"), 90_000);
  const [apiPort, , auth] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  conn = { apiPort, auth };
}
async function stop() {
  if (!app) return;
  try { process.kill(-app.pid, "SIGTERM"); } catch {}
  await wait(4000);
  try { process.kill(-app.pid, "SIGKILL"); } catch {}
  app = null;
  await wait(1500);
}
process.on("SIGINT", async () => { await stop(); process.exit(130); });

async function api(method, p, body) {
  const res = await fetch(`http://127.0.0.1:${conn.apiPort}${p}`, {
    method,
    headers: { "content-type": "application/json", Authorization: `Bearer ${conn.auth}` },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

/** One CDP session on the browser target (for SystemInfo). */
async function browserSession() {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${cdpPort}/json/version`)).json();
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d); pending.delete(d.id); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { send, close: () => ws.close() };
}

/** A CDP session on the app window's page target. */
async function pageSession() {
  const t = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((x) => x.type === "page" && x.url.includes(`:${vitePort}`));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d); pending.delete(d.id); };
  const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  return { send, close: () => ws.close() };
}

/** Self time per function over `ms`, top entries, from a sampled CPU profile of the window. */
async function profileWindow(ms) {
  const page = await pageSession();
  await page.send("Profiler.enable");
  await page.send("Profiler.setSamplingInterval", { interval: 500 });
  await page.send("Profiler.start");
  await wait(ms);
  const { result } = await page.send("Profiler.stop");
  page.close();
  const prof = result.profile;
  fs.writeFileSync(path.join(logs, `window-${Date.now()}.cpuprofile`), JSON.stringify(prof));
  const byId = new Map(prof.nodes.map((n) => [n.id, n]));
  const dt = new Map();
  prof.samples.forEach((s, i) => dt.set(s, (dt.get(s) ?? 0) + (prof.timeDeltas[i] ?? 0)));
  const self = new Map();
  for (const [nid, us] of dt) {
    const n = byId.get(nid);
    const f = n.callFrame;
    const k = `${f.functionName || "(anon)"} ${f.url.replace(/^.*\/(src|node_modules)\//, "$1/").replace(/\?.*$/, "")}:${f.lineNumber + 1}`;
    self.set(k, (self.get(k) ?? 0) + us);
  }
  const total = [...self.values()].reduce((a, b) => a + b, 0);
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, us]) => `${(us / 1000).toFixed(0).padStart(6)} ms ${((us / total) * 100).toFixed(1).padStart(5)}%  ${k}`);
}

/** CPU % per process type (renderer = the main window and any tile pages, gpu, browser = main). */
async function cpuOver(session, ms) {
  const read = async () => (await session.send("SystemInfo.getProcessInfo")).result.processInfo;
  const a = await read();
  await wait(ms);
  const b = await read();
  const out = {};
  for (const p of b) {
    const before = a.find((q) => q.id === p.id);
    if (!before) continue;
    const pct = ((p.cpuTime - before.cpuTime) / (ms / 1000)) * 100;
    const key = p.type;
    out[key] = Math.round(((out[key] ?? 0) + pct) * 10) / 10;
  }
  return out;
}

const STYLE_ID = "perf-probe-style";
const css = (rules) => ui(`(() => { let s = document.getElementById(${JSON.stringify(STYLE_ID)}); if (!s) { s = document.createElement("style"); s.id = ${JSON.stringify(STYLE_ID)}; document.head.appendChild(s); } s.textContent = ${JSON.stringify(rules)}; return true; })()`);
const hold = (id, on) => { const f = path.join(fake, `hold-${id}`); if (on) fs.writeFileSync(f, ""); else fs.rmSync(f, { force: true }); };

const results = [];
let session;
try {
  fs.writeFileSync(path.join(repo, "README.md"), "# Harbor\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "init");
  await launch("setup");
  await api("POST", "/project/add", { path: repo });
  await until("the folder on the workdesk", () => ui(`window.__tcApi.getProjects().some((p) => p.path === ${JSON.stringify(repo)} || p.worktrees.some((w) => w.path === ${JSON.stringify(repo)}))`), 30_000);
  const cwd = await ui(`window.__tcApi.getProjects()[0].worktrees[0].path`);
  const make = async () => { const t = await api("POST", "/terminal/create", { worktree: cwd, type: "claude" }); return t.id ?? t.terminalId ?? t.terminal?.id; };
  const mgr = await make();
  const worker = await make();
  await ui(`window.__tcApi.setWorkspaceManager(${JSON.stringify(mgr)})`);
  const stateFile = path.join(feynestDir, "state.json");
  await until("the workdesk saved", () => { try { const s = fs.readFileSync(stateFile, "utf8"); return s.includes(mgr) && s.includes(worker); } catch { return false; } }, 30_000);
  await stop();
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === "object") { if ((o.id === mgr || o.id === worker) && o.type === "claude") o.chatMode = true; Object.values(o).forEach(walk); } };
  walk(state);
  fs.writeFileSync(stateFile, JSON.stringify(state));

  await launch("run");
  for (const id of [mgr, worker]) {
    const snap = await ui(`window.feynest.chat.snapshot(${JSON.stringify(id)})`);
    if (!snap.running) await ui(`window.feynest.chat.start({ terminalId: ${JSON.stringify(id)}, agent: "claude", cwd: ${JSON.stringify(cwd)}, sessionId: null })`);
    await until(`${id}'s chat`, async () => (await ui(`window.feynest.chat.snapshot(${JSON.stringify(id)})`)).running, 30_000);
  }
  await wait(8000); // let start-up settle
  session = await browserSession();
  const phase = async (name) => { const cpu = await cpuOver(session, WINDOW_MS); results.push({ phase: name, cpu }); console.log(name.padEnd(44), JSON.stringify(cpu)); };

  await phase("idle");
  hold(mgr, true);
  await ui(`window.feynest.chat.send(${JSON.stringify(mgr)}, "perf: stay working")`);
  await until("the manager working", async () => fs.existsSync(path.join(fake, `in-${mgr}.jsonl`)) && fs.readFileSync(path.join(fake, `in-${mgr}.jsonl`), "utf8").includes("holding"), 20_000);
  await wait(2000);
  await phase("manager working");
  hold(worker, true);
  await ui(`window.feynest.chat.send(${JSON.stringify(worker)}, "perf: stay working")`);
  await wait(3000);
  await phase("manager + worker working");
  if (process.env.PERF_PROFILE) {
    const top = await profileWindow(10_000);
    results.push({ profileTop: top });
    console.log("window self time while both work (10 s):\n" + top.join("\n"));
    const idleBefore = null; void idleBefore;
  }
  await css("*, *::before, *::after { animation: none !important; transition: none !important; }");
  await wait(1500);
  await phase("both working, animations off");
  await css("*, *::before, *::after { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }");
  await wait(1500);
  await phase("both working, blur off (animations on)");
  // requestAnimationFrame loops (AgentOrbit) aren't CSS animations: stop them by
  // swapping rAF for a no-op that the loops call next frame.
  await css("");
  await ui(`(() => { window.__perfRaf = window.requestAnimationFrame; window.requestAnimationFrame = () => 0; return true; })()`);
  await wait(1500);
  await phase("both working, rAF loops stopped");
  await css("*, *::before, *::after { animation: none !important; transition: none !important; }");
  await wait(1500);
  await phase("both working, rAF + animations stopped");
  if (process.env.PERF_LAYERS) {
    await ui(`(() => { window.requestAnimationFrame = window.__perfRaf; return true; })()`);
    await css(process.env.PERF_LAYERS);
    await wait(1500);
    await phase("x: both working, layer CSS (no orbit)");
  }
  if (process.env.PERF_EXPERIMENT) {
    // Cheaper ways to keep the same motion.
    await css("*, *::before, *::after { animation-timing-function: steps(3, jump-none) !important; }");
    await wait(1500);
    await phase("x: rAF stopped, CSS in steps");
    await css("*, *::before, *::after { animation: none !important; }");
    await ui(`(() => { const raf = window.__perfRaf; window.requestAnimationFrame = (cb) => setTimeout(() => raf(cb), 1000 / 24); return true; })()`);
    await wait(1500);
    await phase("x: orbit at 24 fps, CSS off");
    await ui(`(() => { const raf = window.__perfRaf; window.requestAnimationFrame = (cb) => setTimeout(() => raf(cb), 1000 / 12); return true; })()`);
    await wait(1500);
    await phase("x: orbit at 12 fps, CSS off");
    await css("*, *::before, *::after { animation-timing-function: steps(3, jump-none) !important; }");
    await wait(1500);
    await phase("x: orbit at 12 fps, CSS in steps");
  }
  await ui(`(() => { window.requestAnimationFrame = window.__perfRaf; return true; })()`);
  await css("");
  await wait(1500);
  await phase("both working, back to normal");
  const running = await ui(`(() => { const out = {}; for (const a of document.getAnimations()) { if (a.playState !== "running") continue; const t = a.effect?.target; const k = (a.animationName ?? a.constructor.name) + " @ " + (t ? (t.className?.baseVal ?? t.className ?? t.tagName) : "?"); out[k] = (out[k] ?? 0) + 1; } return out; })()`);
  results.push({ runningAnimations: running });
  console.log("running animations:", JSON.stringify(running, null, 1));
  hold(mgr, false); hold(worker, false);
  await wait(3000);
  await phase("idle again");
} catch (error) {
  console.error(error?.stack ?? String(error));
  results.push({ error: String(error?.stack ?? error) });
} finally {
  session?.close();
  await stop();
  fs.writeFileSync(path.join(RUN, "results.json"), JSON.stringify({ run: RUN, at: new Date().toISOString(), windowMs: WINDOW_MS, results }, null, 2));
  console.log(`results: ${path.join(RUN, "results.json")}`);
}
