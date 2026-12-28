// An isolated dev Feynest for end-to-end runs, as eval/manager-notices/e2e.mjs
// sets one up: built from this checkout, under
// ~/Library/Caches/feynest-cm-e2e/<kind>/<run>/ with its own HOME, user data
// and repository, and the fake `claude` (eval/manager-notices/fake-claude.mjs)
// first on PATH: no model, no sign-in, no cost. It never touches the installed
// app or the person's own dev app.
//
// Run scripts that use it with Feynest's terminal environment removed, so the
// app under test doesn't think it was started from inside Feynest:
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN -u CLAUDECODE node <script>
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { wait, until, freePort, evaluate } from "../../tests/browser-e2e/lib.mjs";

export { wait, until };

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "../..");
const FAKE_CLAUDE = path.join(ROOT, "eval", "manager-notices", "fake-claude.mjs");

export function createHarness(kind) {
  const RUN = process.env.E2E_RUN ?? path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e", kind, `run-${new Date().toISOString().replace(/[:.]/g, "-")}`);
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

  const h = {
    RUN, home, userData, repo, logs, fake, feynestDir,
    app: null, vitePort: 0, cdpPort: 0, conn: null,
    ui: (expr) => evaluate(h.cdpPort, `:${h.vitePort}`, expr),

    /** A git repository with one commit, for the workdesk's folder. */
    makeRepo() {
      fs.writeFileSync(path.join(repo, "README.md"), "# Harbor\n");
      const git = (...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd: repo, stdio: "ignore" });
      git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "init");
    },

    async launch(label, extraEnv = {}) {
      h.vitePort = await freePort();
      h.cdpPort = await freePort();
      const env = { ...process.env, PATH, HOME: home, FEYNEST_DEV_USER_DATA: userData, FEYNEST_SKIP_LOCK: "1", FEYNEST_DEV_UI_CDP_PORT: String(h.cdpPort), ...extraEnv };
      // To a file, not a pipe: with a pipe, a script that ends first leaves the app
      // writing to nothing, and Electron shows the person a "write EPIPE" dialog.
      const log = fs.openSync(path.join(logs, `app-${label}.log`), "a");
      h.app = spawn("npx", ["vite", "--port", String(h.vitePort), "--strictPort"], { cwd: ROOT, detached: true, stdio: ["ignore", log, log], env });
      fs.closeSync(log);
      const portFile = path.join(feynestDir, "port");
      try { fs.rmSync(portFile); } catch {}
      const failure = () => /Rollup failed to resolve|error when starting dev server|Build failed/.exec(fs.readFileSync(path.join(logs, `app-${label}.log`), "utf8"))?.[0];
      let broke;
      await until("Feynest's window", async () => { if ((broke = failure())) return true; try { return (await (await fetch(`http://127.0.0.1:${h.cdpPort}/json/list`)).json()).some((t) => t.url.includes(`:${h.vitePort}`)); } catch { return false; } }, 240_000, 1000);
      if (broke) throw new Error(`${broke}: see ${logs}`);
      await until("Feynest's API", () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").trim().split("\n").length >= 3, 90_000);
      await until("the app to be ready", () => h.ui("!!window.__tcApi && typeof window.__tcApi.getProjects === 'function'"), 90_000);
      const [apiPort, , auth] = fs.readFileSync(portFile, "utf8").trim().split("\n");
      h.conn = { apiPort, auth };
    },

    async stop() {
      if (!h.app) return;
      try { process.kill(-h.app.pid, "SIGTERM"); } catch {}
      await wait(4000);
      try { process.kill(-h.app.pid, "SIGKILL"); } catch {}
      h.app = null;
      await wait(1500);
    },

    /** Feynest's API, as the harness (no terminal) or as a terminal whose credential the fake recorded. */
    async api(method, p, body, asTerminal) {
      const headers = { "content-type": "application/json", Authorization: `Bearer ${h.conn.auth}` };
      if (asTerminal) {
        const env = h.fakeEnv(asTerminal);
        headers["X-Feynest-Terminal"] = asTerminal;
        headers["X-Feynest-Terminal-Token"] = env.token;
      }
      const res = await fetch(`http://127.0.0.1:${h.conn.apiPort}${p}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
      const text = await res.text();
      if (!res.ok) throw Object.assign(new Error(`${method} ${p}: ${res.status} ${text.slice(0, 300)}`), { status: res.status, body: text });
      return text ? JSON.parse(text) : null;
    },

    /** What the fake recorded at its latest start: id, credential, pid, args. */
    fakeEnv(id) {
      return JSON.parse(fs.readFileSync(path.join(fake, `env-${id}.json`), "utf8"));
    },
    /** What the fake's MCP server answered at the handshake, or null before it has. */
    fakeMcp(id) {
      try { return JSON.parse(fs.readFileSync(path.join(fake, `mcp-${id}.json`), "utf8")); } catch { return null; }
    },
    /** Everything the fake logged: typed lines, chat turns, tool calls. */
    fakeLog(id) {
      try { return fs.readFileSync(path.join(fake, `in-${id}.jsonl`), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
    },

    async addFolder() {
      await h.api("POST", "/project/add", { path: repo });
      await until("the folder on the workdesk", () => h.ui(`window.__tcApi.getProjects().some((p) => p.path === ${JSON.stringify(repo)} || p.worktrees.some((w) => w.path === ${JSON.stringify(repo)}))`), 30_000);
      return h.ui(`window.__tcApi.getProjects()[0].worktrees[0].path`);
    },

    async newTerminal(cwd, type = "claude") {
      const t = await h.api("POST", "/terminal/create", { worktree: cwd, type });
      return t.id ?? t.terminalId ?? t.terminal?.id;
    },

    async saved(ids) {
      const stateFile = path.join(feynestDir, "state.json");
      await until("the workdesk saved", () => { try { const s = fs.readFileSync(stateFile, "utf8"); return ids.every((id) => s.includes(id)); } catch { return false; } }, 30_000);
    },
  };
  process.on("SIGINT", async () => { await h.stop(); process.exit(130); });
  // A script that fails or just ends never leaves its app running.
  process.on("exit", () => { if (h.app) try { process.kill(-h.app.pid, "SIGKILL"); } catch {} });
  return h;
}

/** Processes whose command line matches: pid, rss in MB, command. */
export function processes(pattern) {
  const out = execFileSync("ps", ["-axo", "pid=,ppid=,rss=,command="], { encoding: "utf8" });
  return out.split("\n").map((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    return m ? { pid: Number(m[1]), ppid: Number(m[2]), rssMb: Number(m[3]) / 1024, command: m[4] } : null;
  }).filter((p) => p && pattern.test(p.command));
}

/** Physical footprint in MB (what Activity Monitor shows as Memory), or null. */
export function footprintMb(pid) {
  try {
    const out = execFileSync("footprint", ["-p", String(pid)], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const m = /Footprint:\s*([\d.]+)\s*(KB|MB|GB)/i.exec(out);
    if (!m) return null;
    const n = Number(m[1]);
    return m[2].toUpperCase() === "KB" ? n / 1024 : m[2].toUpperCase() === "GB" ? n * 1024 : n;
  } catch {
    return null;
  }
}

/** A check that's recorded and printed, and fails the run at the end when false. */
export function checks() {
  const list = [];
  const check = (name, ok, detail) => {
    list.push({ name, ok: !!ok, ...(detail !== undefined ? { detail } : {}) });
    console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail !== undefined ? `  ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
  };
  return { list, check, failed: () => list.filter((c) => !c.ok) };
}
