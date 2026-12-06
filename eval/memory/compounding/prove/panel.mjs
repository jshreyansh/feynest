#!/usr/bin/env node
// T-62: the Memory panel in an isolated dev app started from this checkout,
// with real seeded data (panel-seed.ts), kept running for screenshots.
//
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
//     -u CLAUDECODE node eval/memory/compounding/prove/panel.mjs
//
// Everything lives under ~/Library/Caches/feynest-cm-e2e/panel/<run>/: its own
// HOME (~/.feynest-dev, memory, tasks), user data and repository. The installed
// app and the person's dev app are never touched. It prints the CDP and vite
// ports and stays up until killed, so shots.mjs can drive it.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { wait, until, freePort, evaluate } from "../../../../tests/browser-e2e/lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const RUN = process.env.PANEL_RUN ?? path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e", "panel", `run-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const home = path.join(RUN, "home");
const userData = path.join(RUN, "userdata");
const repo = path.join(RUN, "work", "harbor-notes");
const branch = path.join(RUN, "work", "export-fix");
const logs = path.join(RUN, "logs");
const feynestDir = path.join(home, ".feynest-dev");
const fresh = !fs.existsSync(path.join(RUN, "seeded"));
for (const d of [home, userData, repo, logs]) fs.mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(FEYNEST_(PORT_FILE|SOCKET|TERMINAL_ID|TERMINAL_TOKEN|API_URL|TOKEN))$|^CLAUDECODE$|^CLAUDE_CODE_/.test(k)) delete process.env[k];

let app = null;
let vitePort, cdpPort, log = "";
const ui = (expr) => evaluate(cdpPort, `:${vitePort}`, expr);

async function launch(label) {
  vitePort = await freePort();
  cdpPort = await freePort();
  log = "";
  const env = { ...process.env, HOME: home, FEYNEST_DEV_USER_DATA: userData, FEYNEST_SKIP_LOCK: "1", FEYNEST_DEV_UI_CDP_PORT: String(cdpPort), NODE_OPTIONS: "--inspect=0" };
  app = spawn("npx", ["vite", "--port", String(vitePort), "--strictPort"], { cwd: ROOT, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
  const logFile = path.join(logs, `app-${label}.log`);
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => { log += d; fs.appendFileSync(logFile, d); });
  const portFile = path.join(feynestDir, "port");
  try { fs.rmSync(portFile); } catch {}
  await until("Feynest's window", async () => { try { return (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).some((t) => t.url.includes(`:${vitePort}`)); } catch { return false; } }, 240_000, 1000);
  await until("Feynest's API", () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").trim().split("\n").length >= 3, 90_000);
  await until("the app to be ready", () => ui("!!window.__tcApi && typeof window.__tcApi.getProjects === 'function'"), 90_000);
  const [apiPort, , auth] = fs.readFileSync(portFile, "utf8").trim().split("\n");
  return { apiPort, auth };
}
async function stop() {
  if (!app) return;
  try { process.kill(-app.pid, "SIGTERM"); } catch {}
  await wait(4000);
  try { process.kill(-app.pid, "SIGKILL"); } catch {}
  app = null;
  await wait(1500);
}
let conn;
const api = async (method, p, body) => {
  const res = await fetch(`http://127.0.0.1:${conn.apiPort}${p}`, { method, headers: { "content-type": "application/json", Authorization: `Bearer ${conn.auth}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
};
const terminal = async (type, where) => {
  const t = await api("POST", "/terminal/create", { worktree: where, type });
  const id = t.id ?? t.terminalId ?? t.terminal?.id;
  if (!id) throw new Error(`no ${type} terminal in ${where}: ${JSON.stringify(t).slice(0, 300)}`);
  return id;
};
const seed = (workdesk, phase) =>
  execFileSync("npx", ["tsx", "eval/memory/compounding/prove/panel-seed.ts", feynestDir, workdesk, repo, branch, phase], { cwd: ROOT, encoding: "utf8", env: { ...process.env, HOME: home } });

process.on("SIGINT", async () => { await stop(); process.exit(0); });
process.on("SIGTERM", async () => { await stop(); process.exit(0); });

try {
  if (fresh) {
    fs.writeFileSync(path.join(repo, "README.md"), "# Harbor notes\n\nRelease notes and changelog for Harbor.\n");
    fs.writeFileSync(path.join(repo, "CHANGELOG.md"), "# Changelog\n\n## 1.4.0\n- Export button.\n");
    const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd, stdio: "ignore" });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "add", ".");
    git(repo, "commit", "-qm", "init");
    git(repo, "worktree", "add", "-q", "-b", "export-fix", branch);

    conn = await launch("setup");
    await api("POST", "/project/add", { path: repo });
    await until("the folder on the workdesk", () => ui(`window.__tcApi.getProjects().some((p) => p.worktrees.some((w) => w.path.endsWith("export-fix")))`), 30_000).catch(async () => {
      console.log("projects:", JSON.stringify(await ui("window.__tcApi.getProjects()")).slice(0, 800));
      throw new Error("the export-fix worktree is not on the workdesk");
    });
    const workdesk = await ui("window.__tcApi.getActiveCanvasId()");
    // The workspace saves on a 5 s debounce; stopping sooner loses the folder.
    await until("the folder saved", () => { try { return fs.readFileSync(path.join(feynestDir, "state.json"), "utf8").includes("export-fix"); } catch { return false; } }, 30_000);
    await stop();
    const seeded = seed(workdesk, "before");
    fs.writeFileSync(path.join(logs, "seed.json"), seeded);
    console.log("seeded", seeded.trim().split("\n").pop()?.slice(0, 300));

    conn = await launch("panel");
    await until("the folder after relaunch", () => ui(`window.__tcApi.getProjects().some((p) => p.worktrees.some((w) => w.path.endsWith("export-fix")))`), 60_000);
    const wtPath = await ui(`window.__tcApi.getProjects().flatMap((p) => p.worktrees).find((w) => w.path.endsWith("export-fix")).path`);
    const mainPath = await ui(`window.__tcApi.getProjects()[0].path`);
    const a = await terminal("claude", mainPath);
    const b = await terminal("codex", wtPath);
    const c = await terminal("claude", mainPath);
    for (const id of [a, b, c]) await until(`${id}'s brief`, () => ui(`window.feynest.memory.launchBrief(${JSON.stringify(id)}).then((b) => !!b)`), 120_000);
    // The isolated HOME cannot sign Claude in, so its terminal drops to a shell; a signed-out Codex still runs, which is all the curator choice needs.
    await ui(`window.feynest.curator.choose({ runner: "agent", terminal: ${JSON.stringify(b)}, cli: "codex" }).then((r) => r && r.ok)`);
    seed(workdesk, "after");
    fs.writeFileSync(path.join(RUN, "seeded"), JSON.stringify({ workdesk, agents: [a, b, c] }));
  } else {
    conn = await launch("panel");
  }
  fs.writeFileSync(path.join(RUN, "ports.json"), JSON.stringify({ cdpPort, vitePort, run: RUN }));
  console.log(JSON.stringify({ ready: true, cdpPort, vitePort, run: RUN }));
  // Stay up for the screenshots.
  await new Promise(() => {});
} catch (e) {
  console.error(e);
  fs.writeFileSync(path.join(logs, "error.txt"), String(e?.stack ?? e));
  await stop();
  process.exit(1);
}
