#!/usr/bin/env node
// T-41 end to end: a manager running as a chat is told, in the running app,
// when a task it handed out comes back; workers can message it along a wire;
// a notice pending when the app quits is delivered once after it restarts.
//
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
//     -u CLAUDECODE node eval/manager-notices/e2e.mjs
//
// Isolated like eval/memory/compounding/prove/panel.mjs: a dev app from this
// checkout under ~/Library/Caches/feynest-cm-e2e/manager-notices/<run>/ with its
// own HOME (~/.feynest-dev), user data and repository. The person's dev app,
// the installed app and the main checkout are never touched.
//
// What is real: the Electron app, main process, renderer, TaskStore,
// TaskRunner, ManagerNotices, ApiServer, ChatEngine and its Claude
// stream-json driver, the manager role, wires, the HTTP task routes (called
// as each terminal with the credential Feynest gave it, as the MCP bridge does).
// What is stubbed: the `claude` binary (fake-claude.mjs, on the isolated
// PATH where Claude Code would be), since an isolated HOME can't sign in and
// a second paid agent isn't needed to exercise the path.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { wait, until, freePort, evaluate } from "../../tests/browser-e2e/lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const RUN = process.env.E2E_RUN ?? path.join(os.homedir(), "Library", "Caches", "feynest-cm-e2e", "manager-notices", `run-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const home = path.join(RUN, "home");
const userData = path.join(RUN, "userdata");
const repo = path.join(RUN, "work", "harbor");
const logs = path.join(RUN, "logs");
const fake = path.join(RUN, "fake");
const feynestDir = path.join(home, ".feynest-dev");
const outboxFile = path.join(feynestDir, "manager-notices.json");
for (const d of [home, userData, repo, logs, fake]) fs.mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(FEYNEST_(PORT_FILE|SOCKET|TERMINAL_ID|TERMINAL_TOKEN|API_URL|TOKEN))$|^CLAUDECODE$|^CLAUDE_CODE_/.test(k)) delete process.env[k];

// The fake `claude`, where Claude Code's installer puts it, first on PATH.
const bin = path.join(home, ".local", "bin");
fs.mkdirSync(bin, { recursive: true });
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\nFAKE_CLAUDE_DIR=${JSON.stringify(fake)} exec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(HERE, "fake-claude.mjs"))} "$@"\n`, { mode: 0o755 });
for (const rc of [".zshenv", ".zshrc", ".zprofile", ".bash_profile"]) fs.writeFileSync(path.join(home, rc), `export PATH=${JSON.stringify(bin)}:"$PATH"\n`);
const realLocalBin = path.join(os.homedir(), ".local", "bin");
const PATH = [bin, ...String(process.env.PATH).split(":").filter((p) => p && p !== realLocalBin)].join(":");

const results = [];
const step = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`); };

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

/** Feynest's API, as the app (no terminal) or as one terminal with its own credential. */
async function api(method, p, body, as) {
  const cred = as ? JSON.parse(fs.readFileSync(path.join(fake, `env-${as}.json`), "utf8")) : null;
  const res = await fetch(`http://127.0.0.1:${conn.apiPort}${p}`, {
    method,
    headers: { "content-type": "application/json", Authorization: `Bearer ${conn.auth}`, ...(cred ? { "X-Feynest-Terminal": cred.id, "X-Feynest-Terminal-Token": cred.token } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) throw Object.assign(new Error(`${method} ${p}: ${res.status} ${text.slice(0, 300)}`), { status: res.status, json });
  return json;
}
const received = (id) => { try { return fs.readFileSync(path.join(fake, `in-${id}.jsonl`), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const notices = (id) => received(id).filter((m) => m.event === "user" && m.text.startsWith("[Feynest]"));
const outbox = () => { try { return JSON.parse(fs.readFileSync(outboxFile, "utf8")); } catch { return { pending: [], sent: [] }; } };
const chatSnapshot = (id) => ui(`window.feynest.chat.snapshot(${JSON.stringify(id)})`);
async function ensureChat(id, cwd, since) {
  const snap = await chatSnapshot(id);
  if (!snap.running) {
    const r = await ui(`window.feynest.chat.start({ terminalId: ${JSON.stringify(id)}, agent: "claude", cwd: ${JSON.stringify(cwd)}, sessionId: null })`);
    assert.ok(r?.ok, `chat start for ${id}: ${JSON.stringify(r)}`);
  }
  await until(`${id}'s chat`, async () => (await chatSnapshot(id)).running, 30_000);
  // Its credential is this launch's: the fake wrote it when this chat started.
  await until(`${id}'s credential`, () => { try { const e = JSON.parse(fs.readFileSync(path.join(fake, `env-${id}.json`), "utf8")); return e.mode === "chat" && Date.parse(e.startedAt) >= since; } catch { return false; } }, 30_000);
}
const hold = (id, on) => { const f = path.join(fake, `hold-${id}`); if (on) fs.writeFileSync(f, ""); else fs.rmSync(f, { force: true }); };

let mgr, worker, workdesk, cwd;
try {
  // ── Setup: a folder, two Claude terminals, the first as the workdesk's manager.
  fs.writeFileSync(path.join(repo, "README.md"), "# Harbor\n");
  const git = (...a) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", ...a], { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main"); git("add", "."); git("commit", "-qm", "init");
  await launch("setup");
  await api("POST", "/project/add", { path: repo });
  await until("the folder on the workdesk", () => ui(`window.__tcApi.getProjects().some((p) => p.path === ${JSON.stringify(repo)} || p.worktrees.some((w) => w.path === ${JSON.stringify(repo)}))`), 30_000);
  workdesk = await ui("window.__tcApi.getActiveCanvasId()");
  cwd = await ui(`window.__tcApi.getProjects()[0].worktrees[0].path`);
  const make = async () => { const t = await api("POST", "/terminal/create", { worktree: cwd, type: "claude" }); return t.id ?? t.terminalId ?? t.terminal?.id; };
  mgr = await make();
  worker = await make();
  await ui(`window.__tcApi.setWorkspaceManager(${JSON.stringify(mgr)})`);
  const stateFile = path.join(feynestDir, "state.json");
  await until("the workdesk saved", () => { try { const s = fs.readFileSync(stateFile, "utf8"); return s.includes(`"workspaceManagerTerminalId":"${mgr}"`) || s.includes(`"workspaceManagerTerminalId": "${mgr}"`) ? s.includes(worker) : false; } catch { return false; } }, 30_000);
  await stop();
  // Both open as chats (the setting "new agents open as a chat", saved): no PTY, only the chat engine.
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  let flipped = 0;
  const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === "object") { if ((o.id === mgr || o.id === worker) && o.type === "claude") { o.chatMode = true; flipped++; } Object.values(o).forEach(walk); } };
  walk(state);
  assert.ok(flipped >= 2, `both terminals set to chat mode (${flipped})`);
  fs.writeFileSync(stateFile, JSON.stringify(state));

  // ── Run 1.
  let since = Date.now();
  await launch("run1");
  await ensureChat(mgr, cwd, since);
  await ensureChat(worker, cwd, since);
  const seen = await ui(`({ manager: window.__tcApi.workdeskManagerOf(${JSON.stringify(workdesk)}), mgr: window.__tcApi.taskTerminal(${JSON.stringify(mgr)}), worker: window.__tcApi.taskTerminal(${JSON.stringify(worker)}) })`);
  fs.writeFileSync(path.join(logs, "terminals.json"), JSON.stringify(seen, null, 2));
  assert.equal(seen.manager, mgr, "the manager role");
  step("manager runs as a chat with no PTY", seen.mgr?.ptyId == null && seen.worker?.ptyId == null, `manager ptyId=${seen.mgr?.ptyId ?? null}, worker ptyId=${seen.worker?.ptyId ?? null}, both chats running`);

  // (3) A worker messages the chat manager along a wire.
  await api("POST", `/terminal/${mgr}/connect-nodes`, { source: { kind: "terminal", id: worker }, target: { kind: "terminal", id: mgr } }, mgr);
  const hello = "E2E: hello from the worker along the wire";
  const sent = await api("POST", `/terminal/${worker}/send-to-connected`, { message: hello, to: mgr }, worker);
  fs.writeFileSync(path.join(logs, "send-to-connected.json"), JSON.stringify(sent, null, 2));
  await until("the wire message in the manager's chat", () => received(mgr).some((m) => m.event === "user" && m.text.includes(hello)), 20_000).catch(() => {});
  const got = received(mgr).filter((m) => m.event === "user" && m.text.includes(hello));
  step("(3) worker send_to_connected reaches the chat manager", sent?.ok === true && !JSON.stringify(sent).includes("isn't running") && got.length === 1, `response ${JSON.stringify(sent).slice(0, 160)}; manager chat got it ${got.length}×`);

  // (1) The manager hands out a task; the worker finishes it as itself.
  const created = await api("POST", `/terminal/${mgr}/tasks`, { title: "E2E: write the release note", done_when: ["The release note exists"] }, mgr);
  const t1 = created.task ?? created;
  hold(worker, true);
  await api("POST", `/terminal/${mgr}/tasks/${t1.id}/hand-over`, { terminal: worker }, mgr);
  await until("the brief in the worker's chat", () => received(worker).some((m) => m.event === "user" && m.text.includes(t1.name)), 30_000);
  assert.equal(notices(mgr).length, 0, "nothing told before it comes back");
  const finished = await api("POST", `/terminal/${worker}/tasks/${t1.id}/finish`, { summary: "Wrote the release note.", lines: (t1.done_when ?? []).map((l) => ({ line: l.id, checked: true, how: "read it back" })) }, worker);
  fs.writeFileSync(path.join(logs, "finish-1.json"), JSON.stringify(finished, null, 2));
  hold(worker, false);
  const t0 = Date.now();
  await until("a [Feynest] notice in the manager's chat", () => notices(mgr).length > 0, 30_000);
  const latency = Date.now() - t0;
  await wait(1500);
  const n1 = notices(mgr);
  const snap1 = await chatSnapshot(mgr);
  const ev = snap1.events;
  const at = ev.findIndex((e) => e.kind === "user_message" && e.text.startsWith("[Feynest]"));
  const turnAfter = at >= 0 && ev.slice(at + 1).some((e) => e.kind === "turn_ended");
  const userCopies = ev.filter((e) => e.kind === "user_message" && e.text.startsWith("[Feynest]")).length;
  step("(1) the manager chat gets exactly one [Feynest] line, which runs as a turn",
    n1.length === 1 && n1[0].text.includes(t1.name) && !n1[0].text.includes("\n") && n1[0].queued === false && userCopies === 1 && turnAfter,
    `${latency} ms after finish; ${JSON.stringify(n1[0]?.text)}; idle when it came (queued=${n1[0]?.queued}); chat snapshot: ${userCopies} user_message, turn ended after it: ${turnAfter}`);

  // (2) Same change again: the worker finishes again and reports on it; restart-free re-save.
  const again = [];
  for (const [what, p, body] of [["finish again", "finish", { summary: "Wrote the release note.", lines: (t1.done_when ?? []).map((l) => ({ line: l.id, checked: true, how: "read it back" })) }], ["report after done", "report", { say: "Double-checked the note." }]]) {
    try { await api("POST", `/terminal/${worker}/tasks/${t1.id}/${p}`, body, worker); again.push(`${what}: accepted`); } catch (e) { again.push(`${what}: refused ${e.status}`); }
  }
  await wait(12_000); // three coalescing windows
  const n2 = notices(mgr).filter((m) => m.text.includes(t1.name));
  const box1 = outbox();
  const keys1 = box1.sent.filter((k) => k.includes(`/${t1.id}|`));
  step("(2) a second identical change gives no duplicate", n2.length === 1 && keys1.length === 1 && box1.pending.length === 0,
    `${again.join("; ")}; after 12 s the manager has ${n2.length} notice for ${t1.name}; outbox sent keys for it: ${JSON.stringify(keys1)}, pending ${box1.pending.length}`);

  // (4) A notice pending while the manager's chat is stopped survives a restart and arrives once.
  await ui(`window.feynest.chat.stop(${JSON.stringify(mgr)})`);
  await until("the manager's chat stopped", async () => !(await chatSnapshot(mgr)).running, 15_000);
  const created2 = await api("POST", `/terminal/${mgr}/tasks`, { title: "E2E: update the changelog", done_when: ["The changelog lists 1.5"] }, mgr);
  const t2 = created2.task ?? created2;
  hold(worker, true);
  await api("POST", `/terminal/${mgr}/tasks/${t2.id}/hand-over`, { terminal: worker }, mgr);
  await until("the second brief in the worker's chat", () => received(worker).some((m) => m.event === "user" && m.text.includes(t2.name)), 30_000);
  await api("POST", `/terminal/${worker}/tasks/${t2.id}/finish`, { summary: "Updated the changelog.", lines: (t2.done_when ?? []).map((l) => ({ line: l.id, checked: true, how: "read it back" })) }, worker);
  hold(worker, false);
  await until("the notice pending in the outbox", () => outbox().pending.some((p) => p.task === t2.id), 20_000);
  const pendingBefore = outbox().pending.filter((p) => p.task === t2.id);
  fs.writeFileSync(path.join(logs, "outbox-before-restart.json"), JSON.stringify(outbox(), null, 2));
  assert.equal(notices(mgr).filter((m) => m.text.includes(t2.name)).length, 0, "not delivered while the chat is stopped");
  await stop();

  since = Date.now();
  await launch("run2");
  await ensureChat(mgr, cwd, since);
  const mgrPid = JSON.parse(fs.readFileSync(path.join(fake, `env-${mgr}.json`), "utf8")).pid;
  await until("the pending notice after the restart", () => notices(mgr).some((m) => m.text.includes(t2.name)), 90_000);
  await wait(40_000); // longer than one retry period: a second delivery would show
  const n4 = notices(mgr).filter((m) => m.text.includes(t2.name));
  const n4t1 = notices(mgr).filter((m) => m.text.includes(t1.name));
  const box2 = outbox();
  fs.writeFileSync(path.join(logs, "outbox-after-restart.json"), JSON.stringify(box2, null, 2));
  step("(4) a notice pending at quit is delivered once after the restart",
    pendingBefore.length === 1 && n4.length === 1 && n4[0].pid === mgrPid && n4t1.length === 1 && box2.pending.length === 0,
    `pending before quit: ${pendingBefore.map((p) => p.kind).join(",")}; after restart ${n4.length}× to the new chat (pid ${n4[0]?.pid}, chat pid ${mgrPid}): ${JSON.stringify(n4[0]?.text)}; ${t1.name} still told ${n4t1.length}×; outbox pending ${box2.pending.length}`);
} catch (error) {
  step("run", false, error?.stack ?? String(error));
} finally {
  await stop();
  fs.writeFileSync(path.join(RUN, "results.json"), JSON.stringify({ run: RUN, at: new Date().toISOString(), terminals: { manager: mgr, worker }, results, managerReceived: received(mgr ?? "-"), workerReceived: received(worker ?? "-") }, null, 2));
  console.log(`results: ${path.join(RUN, "results.json")}`);
  process.exitCode = results.length && results.every((r) => r.ok) ? 0 : 1;
}
