#!/usr/bin/env node
// Sleeping agents, end to end: restored asleep, woken by whatever reaches
// them, put to sleep again when idle, and nothing lost on the way.
//
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
//     -u CLAUDECODE node eval/perf/sleep-e2e.mjs
//
// An isolated dev Feynest (eval/perf/harness.mjs) with a manager and three
// workers, all fake `claude` terminals. The workers are given sessions to
// resume (in the saved workdesk, while Feynest is closed), so on the next start
// they qualify to wait asleep. The idle time is shortened to seconds with
// FEYNEST_AGENT_SLEEP_AFTER_MS. Checks:
//   - restore: the manager starts, the workers don't;
//   - a manager's send_prompt_to_node wakes a worker, resuming its session,
//     and the prompt arrives exactly once;
//   - typing into a sleeping worker wakes it and the line arrives once;
//   - waking from the window (focus / the chip) starts it with nothing typed;
//   - idle workers go back to sleep; the manager never does;
//   - one woken again after sleeping resumes the same session;
//   - quitting with sleeping agents leaves nothing running, and they wait
//     asleep again on the next start;
//   - closing a sleeping terminal starts nothing.
import fs from "node:fs";
import path from "node:path";
import { createHarness, processes, checks, wait, until } from "./harness.mjs";

const h = createHarness("sleep");
const { check, list, failed } = checks();
const results = { checks: list, phases: [] };
const IDLE_MS = 15_000;
const sleepEnv = { FEYNEST_AGENT_SLEEP_AFTER_MS: String(IDLE_MS), FEYNEST_AGENT_SLEEP_CHECK_MS: "2000" };

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** The fake's current process for a terminal, or null when it isn't running. */
function running(id) {
  try {
    const env = h.fakeEnv(id);
    return alive(env.pid) ? env : null;
  } catch {
    return null;
  }
}
function debugLog() {
  try { return fs.readFileSync(path.join(h.feynestDir, "session-debug.log"), "utf8"); } catch { return ""; }
}
async function ptyOf(id) {
  return until(`${id}'s terminal`, async () => {
    const s = await h.api("GET", `/terminal/${id}/status`).catch(() => null);
    return s?.ptyId ?? s?.terminal?.ptyId ?? null;
  }, 30_000);
}
async function type(id, text) {
  const ptyId = await ptyOf(id);
  await h.ui(`window.feynest.terminal.input(${ptyId}, ${JSON.stringify(`${text}\r`)})`);
}
const typedLines = (id, needle) => h.fakeLog(id).filter((e) => e.event === "typed" && e.text.includes(needle));
function snapshot(label, ids) {
  const state = Object.fromEntries(ids.map((id) => [id, running(id) ? "running" : "asleep"]));
  results.phases.push({ label, state });
  console.log(`  [${label}] ${JSON.stringify(state)}`);
  return state;
}

try {
  h.makeRepo();
  await h.launch("setup");
  const cwd = await h.addFolder();
  const mgr = await h.newTerminal(cwd);
  const workers = [await h.newTerminal(cwd), await h.newTerminal(cwd), await h.newTerminal(cwd)];
  const [w1, w2, w3] = workers;
  const all = [mgr, ...workers];
  await h.ui(`window.__tcApi.setWorkspaceManager(${JSON.stringify(mgr)})`);
  await h.saved(all);
  await until("every agent up", () => all.every((id) => h.fakeMcp(id)), 60_000);
  await h.stop();

  // Give the workers sessions to resume, as real agents would have, and focus none.
  const stateFile = path.join(h.feynestDir, "state.json");
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const sessionOf = Object.fromEntries(workers.map((id, i) => [id, `fake-session-${i + 1}`]));
  const walk = (o) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === "object") {
      if (all.includes(o.id) && o.type === "claude") {
        if (sessionOf[o.id]) o.sessionId = sessionOf[o.id];
        o.focused = false;
      }
      Object.values(o).forEach(walk);
    }
  };
  walk(state);
  fs.writeFileSync(stateFile, JSON.stringify(state));
  for (const id of all) for (const f of [`env-${id}.json`, `mcp-${id}.json`]) fs.rmSync(path.join(h.fake, f), { force: true });

  // 1. Restore: the manager starts, the workers wait asleep.
  await h.launch("restore", sleepEnv);
  await until("the manager started", () => running(mgr), 60_000);
  await wait(6000);
  let s = snapshot("restored", all);
  check("restore: the manager is running", s[mgr] === "running");
  check("restore: every worker waits asleep", workers.every((id) => s[id] === "asleep"));
  check("restore: the log says they were created asleep", (debugLog().match(/terminal:create => ptyId=\d+ pid=null \(asleep\)/g) ?? []).length === workers.length);
  await until("the manager's tools", () => h.fakeMcp(mgr), 30_000);

  // 2. The manager's prompt wakes w1, which resumes its session, and gets it once.
  await type(mgr, `mcp:send_prompt_to_node ${JSON.stringify({ id: w1, prompt: "task one for w1" })}`);
  await until("w1 to get the prompt", () => typedLines(w1, "task one for w1").length > 0, 60_000);
  await wait(2500);
  const sent = h.fakeLog(mgr).filter((e) => e.event === "mcp" && e.tool === "send_prompt_to_node").at(-1);
  check("wake by prompt: the manager's send succeeded", sent && !sent.isError, sent?.text?.slice(0, 120));
  check("wake by prompt: w1 resumed its own session", (() => { const a = h.fakeEnv(w1).args; return a.includes("--resume") && a[a.indexOf("--resume") + 1] === sessionOf[w1]; })(), h.fakeEnv(w1).args.join(" ").slice(0, 160));
  check("wake by prompt: the prompt arrived exactly once", typedLines(w1, "task one for w1").length === 1, typedLines(w1, "task one for w1").length);
  check("wake by prompt: w1 has its tools again", await until("w1's tools", () => h.fakeMcp(w1), 30_000).then((m) => m.serverInfo?.name === "feynest").catch(() => false));

  // 3. Typing into w2 wakes it; the line arrives once.
  await type(w2, "typed while asleep");
  await until("w2 to get the line", () => typedLines(w2, "typed while asleep").length > 0, 60_000);
  await wait(2000);
  check("wake by typing: the line arrived exactly once", typedLines(w2, "typed while asleep").length === 1);

  // 4. The window wakes w3 (as focusing its tile does), with nothing typed.
  const w3pty = await ptyOf(w3);
  const woke = await h.ui(`window.feynest.terminal.wake(${w3pty})`);
  await until("w3 running", () => running(w3), 60_000);
  await wait(2000);
  check("wake from the window: w3 started", woke === true && !!running(w3));
  check("wake from the window: nothing was typed into it", h.fakeLog(w3).filter((e) => e.event === "typed").length === 0);
  s = snapshot("all woken", all);

  // 5. Left idle, the workers sleep again; the manager doesn't.
  const pids = Object.fromEntries(workers.map((id) => [id, running(id)?.pid]));
  await until("the idle workers asleep", () => workers.every((id) => !running(id)), IDLE_MS + 60_000, 1000);
  s = snapshot("idle", all);
  check("idle: every worker went back to sleep", workers.every((id) => s[id] === "asleep"));
  check("idle: their processes are gone", workers.every((id) => !alive(pids[id])));
  check("idle: the manager stays awake", s[mgr] === "running");
  check("idle: the log says why", (debugLog().match(/agent-sleep slept/g) ?? []).length >= 3);
  const workerPtys = await Promise.all(workers.map((id) => ptyOf(id)));
  check("idle: sleeping isn't an exit (no terminal:exit for them)", !workerPtys.some((pty) => new RegExp(`terminal:exit ptyId=${pty} `).test(debugLog())), workerPtys);

  // 6. Woken again after sleeping, w1 resumes the same session and gets the prompt once.
  await type(mgr, `mcp:send_prompt_to_node ${JSON.stringify({ id: w1, prompt: "task two for w1" })}`);
  await until("w1 to get the second prompt", () => typedLines(w1, "task two for w1").length > 0, 60_000);
  await wait(2000);
  const args = h.fakeEnv(w1).args;
  check("wake after idle: same session resumed", args.includes("--resume") && args[args.indexOf("--resume") + 1] === sessionOf[w1], args.join(" ").slice(0, 160));
  check("wake after idle: the prompt arrived exactly once", typedLines(w1, "task two for w1").length === 1);
  check("wake after idle: the first prompt wasn't sent again", typedLines(w1, "task one for w1").length === 1);

  // 7. Quit with agents asleep: nothing left running; next start they wait asleep again.
  const before = all.map((id) => running(id)?.pid).filter(Boolean);
  await h.stop();
  await wait(2000);
  check("quit: no agent process left behind", before.every((pid) => !alive(pid)));
  check("quit: no connector left behind", processes(/feynest-bridge\/(dist\/)?feynest-mcp$/).filter((p) => !p.command.includes("/Applications/")).length === 0);
  for (const id of all) fs.rmSync(path.join(h.fake, `env-${id}.json`), { force: true });
  await h.launch("restart", sleepEnv);
  await until("the manager started again", () => running(mgr), 60_000);
  await wait(6000);
  s = snapshot("restarted", all);
  check("restart: the workers wait asleep again", workers.every((id) => s[id] === "asleep"));

  // 8. What the window looks like with agents asleep.
  const clickText = (label) => h.ui(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); b?.click(); return !!b; })()`);
  await clickText("Skip setup");
  await wait(800);
  await clickText("Fit");
  await wait(2500);
  results.chips = await h.ui(`document.querySelectorAll('.tc-asleep-chip').length`);
  console.log(`  asleep chips on screen: ${results.chips}`);
  const page = (await (await fetch(`http://127.0.0.1:${h.cdpPort}/json/list`)).json()).find((t) => t.type === "page" && t.url.includes(`:${h.vitePort}`));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const shot = await new Promise((r) => { ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) r(d.result?.data); }; ws.send(JSON.stringify({ id: 1, method: "Page.captureScreenshot", params: { format: "png" } })); });
  ws.close();
  if (shot) fs.writeFileSync(path.join(h.RUN, "asleep.png"), Buffer.from(shot, "base64"));

  // 9. The composer (the box under a tile) wakes w2 and its message arrives once.
  const w2pty = await ptyOf(w2);
  const request = { terminalId: w2, ptyId: w2pty, terminalType: "claude", worktreePath: cwd, text: "sent from the composer", images: [] };
  const submitted = await h.ui(`window.feynest.composer.submit(${JSON.stringify(request)})`);
  check("composer: accepted for a sleeping agent", submitted?.ok === true, submitted);
  await until("w2 to get the composer message", () => typedLines(w2, "sent from the composer").length > 0, 60_000).catch(() => null);
  await wait(2000);
  check("composer: the message arrived exactly once", typedLines(w2, "sent from the composer").length === 1, typedLines(w2, "sent from the composer").length);

  // 10. Closing a sleeping terminal starts nothing.
  await h.api("DELETE", `/terminal/${w3}`);
  await wait(3000);
  check("close: a sleeping terminal closes without starting", !running(w3));
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error));
} finally {
  await h.stop();
  fs.writeFileSync(path.join(h.RUN, "results.json"), JSON.stringify(results, null, 2));
  console.log(`\n${list.length - failed().length}/${list.length} checks passed. Results: ${path.join(h.RUN, "results.json")}`);
  process.exit(failed().length ? 1 : 0);
}
