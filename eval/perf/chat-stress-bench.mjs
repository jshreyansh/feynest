#!/usr/bin/env node
/**
 * What makes Feynest hang: several agents writing in long chats while browser
 * tiles are open and the canvas moves. Isolated app (harness.mjs), a made-up
 * session and a fake `claude`: no model, no network, never the installed app.
 * It runs React's production build (NODE_ENV), so figures are close to the
 * packaged app's.
 *
 *   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN -u CLAUDECODE \
 *     node eval/perf/chat-stress-bench.mjs [stress|tools|huge|leaks|break|soak] [--profile]
 *
 * `stress` is the gate: it fails when the window uses 60% of a core or more,
 * runs for over 50 ms without a break, or takes over 100 ms to answer.
 * stall-probe.mjs runs beside each measurement: when the Mac itself held an
 * outside program up for over 50 ms, limits aren't judged and it exits with 2.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
process.env.NODE_ENV = "production";
const { createHarness, processes, footprintMb, checks, wait, until } = await import("./harness.mjs");
const { longSession } = await import("./fake-session.mjs");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2]?.startsWith("--") ? "stress" : process.argv[2] ?? "stress";
const PROFILE = process.argv.includes("--profile");
const CHATS = Number(process.env.CHATS) || 3;
const LIMIT_S = Number(process.env.LIMIT_S) || (mode === "soak" ? 400 : 110);
const { check, failed } = checks();
const h = createHarness("chat-stress");

async function connect(port, match) {
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(match);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let n = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); const w = waiting.get(d.id); if (w) { waiting.delete(d.id); d.error ? w[1](new Error(d.error.message)) : w[0](d.result); } };
  return (method, params = {}) => new Promise((r, j) => { const id = ++n; waiting.set(id, [r, j]); ws.send(JSON.stringify({ id, method, params })); });
}

const cpuSeconds = (pids) => {
  const out = {};
  for (const line of execFileSync("ps", ["-o", "pid=,time=", "-p", pids.join(",")], { encoding: "utf8" }).trim().split("\n")) {
    const [pid, time] = line.trim().split(/\s+/);
    out[pid] = time.split(":").reduce((s, x) => s * 60 + Number(x), 0);
  }
  return out;
};

/** How fast this Mac is right now: about 450 ms on an M3 with nothing else going on. Figures of a slow moment don't compare. */
const speed = () => { const t = performance.now(); let x = 0; for (let i = 0; i < 3e8; i++) x += i % 7; return x && Math.round(performance.now() - t); };

/** CPU seconds of every program on the Mac, by pid. */
const everyone = () => {
  const out = {};
  for (const line of execFileSync("ps", ["-Ao", "pid=,time=,comm="], { encoding: "utf8" }).trim().split("\n")) {
    const [, pid, time, name] = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    out[pid] = [time.split(":").reduce((s, x) => s * 60 + Number(x), 0), name.split("/").pop()];
  }
  return out;
};

/** Measurements during which the Mac itself stalled. */
const held = [];
const steady = (name) => !held.some((x) => x.startsWith(`${name} (`));
let at = "";
const step = (name) => { at = name; };
/** What the window is doing when a run gets stuck: its stacks, and whether it still answers. */
let stuck = async () => {};

async function main() {
  console.log("speed check ms", speed());
  h.makeRepo();
  fs.writeFileSync(path.join(h.home, ".local/bin/claude"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(HERE, "fake-streaming-claude.mjs"))} "$@"\n`, { mode: 0o755 });
  await h.launch("run");
  const send = await connect(h.cdpPort, (t) => t.type === "page" && t.url.includes(`:${h.vitePort}`) && !t.url.includes("notch"));
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Performance.enable");
  await send("Profiler.enable");
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const mine = new RegExp(h.userData.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const procs = () => processes(mine).map((p) => ({ ...p, type: /--type=(\S+)/.exec(p.command)?.[1] }));
  const gpu = () => procs().find((p) => p.type === "gpu-process");
  const windowPid = procs().filter((p) => p.type === "renderer").sort((a, b) => b.rssMb - a.rssMb)[0].pid;
  const pages = () => procs().filter((p) => p.type === "renderer" && p.pid !== windowPid);
  const memory = () => ({ window: Math.round(footprintMb(windowPid) ?? 0), main: Math.round(footprintMb(gpu().ppid) ?? 0), pages: Math.round(pages().reduce((s, p) => s + (footprintMb(p.pid) ?? 0), 0)) });
  const metrics = async () => Object.fromEntries((await send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
  const settled = async () => {
    for (let i = 0; i < 2; i++) { await send("HeapProfiler.collectGarbage"); await wait(500); }
    const m = await metrics();
    return { ...memory(), heap: Math.round(m.JSHeapUsedSize / 1e6), nodes: m.Nodes, listeners: m.JSEventListeners };
  };
  const chats = (expr) => ev(`(async () => { const S = (await import("/src/stores/managerChatStore.ts")).useManagerChatStore; const P = (await import("/src/stores/projectStore.ts")).useProjectStore; const C = (await import("/src/stores/canvasStore.ts")).useCanvasStore; const B = (await import("/src/stores/browserCardStore.ts")).useBrowserCardStore; const R = (await import("/src/stores/canvasRegistryStore.ts")).useCanvasRegistryStore; ${expr} })()`);

  stuck = async () => {
    const file = path.join(h.RUN, "../stuck-window.txt");
    try { execFileSync("sample", [String(windowPid), "2", "-file", file], { stdio: "ignore" }); } catch { /* no sample: the process is gone */ }
    const answer = await Promise.race([ev(`JSON.stringify({ tiles: document.querySelectorAll("webview").length, hidden: document.hidden, moving: window.__moving, terminals: window.__tcApi.getProjects().flatMap((p) => p.worktrees.flatMap((w) => w.terminals.map((t) => [t.id, t.status, t.chatMode, t.ptyId]))) })`).catch(String), wait(3000).then(() => "no answer in 3 s")]);
    console.error("stuck at:", at, "| window says:", answer, "| cpu", execFileSync("ps", ["-o", "pcpu=", "-p", String(windowPid)], { encoding: "utf8" }).trim(), "| stacks:", file, "| logs:", path.join(h.RUN, "../stuck-logs"));
    fs.cpSync(path.join(h.RUN, "logs"), path.join(h.RUN, "../stuck-logs"), { recursive: true });
  };
  const ids = [], sessions = [];
  /** Letters each chat shows so far, so a phase can prove its agents were really writing. */
  const letters = () => chats(`return ${JSON.stringify(ids)}.map((id) => (S.getState().transcripts[id]?.messages ?? []).reduce((n, m) => n + (m.parts ?? []).reduce((k, p) => k + (p.text?.length ?? 0), 0), 0));`);
  async function measure(name, seconds, writing = 0, start = () => {}) {
    const l0 = await letters();
    await ev(`(() => { const s = window.__m = { gaps: [], long: [], on: true }; let last = performance.now(); (function f(now) { if (!s.on) return; if (now) { s.gaps.push(now - last); last = now; } requestAnimationFrame(f); })(); s.po = new PerformanceObserver((l) => l.getEntries().forEach((e) => s.long.push(Math.round(e.duration)))); s.po.observe({ entryTypes: ["longtask"] }); return 1; })()`);
    const g = gpu(), guests = pages().map((p) => p.pid), all = [windowPid, g.pid, g.ppid, ...guests];
    if (PROFILE) await send("Profiler.start");
    step(name);
    const probe = spawn(process.execPath, [path.join(HERE, "stall-probe.mjs")], { stdio: ["ignore", "pipe", "ignore"] });
    let probed = "";
    probe.stdout.on("data", (d) => (probed += d));
    await until("the probe", () => probed.includes("ready"), 5000, 20);
    const e0 = everyone();
    const c0 = cpuSeconds(all), m0 = await metrics(), t0 = Date.now();
    // Not awaited: when the window hangs, even the answer to "sent" waits.
    const started = Promise.resolve(start()).catch(() => {});
    // How long the window takes to answer the simplest question, asked again and again.
    let asking = true, slowest = 0;
    const asks = (async () => { while (asking) { const t = performance.now(); await ev("1"); slowest = Math.max(slowest, performance.now() - t); await wait(50); } })();
    await wait(seconds * 1000);
    asking = false;
    await asks;
    const m1 = await metrics(), c1 = cpuSeconds(all), s = (Date.now() - t0) / 1000;
    const e1 = everyone(), own = new Set([...procs().map((p) => String(p.pid)), String(process.pid), String(probe.pid)]);
    const others = Object.entries(e1).filter(([pid]) => !own.has(pid)).map(([pid, [t, n]]) => [Math.round(((t - (e0[pid]?.[0] ?? 0)) / s) * 100), n]).sort((a, b) => b[0] - a[0]);
    probe.kill("SIGTERM");
    await new Promise((r) => probe.on("close", r));
    const mac = { ...JSON.parse(probed.split("\n")[1]), others: others.reduce((n, [c]) => n + c, 0), busiest: others.slice(0, 3).map(([c, n]) => `${n} ${c}%`) };
    if (PROFILE) console.log(hottest((await send("Profiler.stop")).profile));
    const written = (await letters()).map((n, i) => Math.round((n - l0[i]) / s));
    const f = JSON.parse(await ev(`(() => { const s = window.__m; s.on = false; s.po.disconnect(); return JSON.stringify({ gaps: s.gaps, long: s.long }); })()`));
    const pct = (pid) => Math.round((((c1[pid] ?? 0) - (c0[pid] ?? 0)) / s) * 1000) / 10;
    f.gaps.sort((a, b) => a - b);
    const r = {
      name, window: pct(windowPid), main: pct(g.ppid), gpu: pct(g.pid), pages: Math.round(guests.reduce((a, p) => a + pct(p), 0)),
      busyMs: Math.round((1000 * (m1.TaskDuration - m0.TaskDuration)) / s), scriptMs: Math.round((1000 * (m1.ScriptDuration - m0.ScriptDuration)) / s),
      layouts: Math.round((m1.LayoutCount - m0.LayoutCount) / s), layoutMs: Math.round((1000 * (m1.LayoutDuration - m0.LayoutDuration)) / s),
      fps: Math.round(f.gaps.length / s), p95Gap: Math.round(f.gaps[Math.floor(f.gaps.length * 0.95)] ?? 0), maxGap: Math.round(f.gaps.at(-1) ?? 9999), answersMs: Math.round(slowest), longTasks: f.long.length, maxTask: Math.max(0, ...f.long),
    };
    console.log(JSON.stringify({ ...r, lettersPerSecond: written }), "mac", JSON.stringify(mac));
    if (mac.worst > 50) held.push(`${name} (${mac.worst} ms)`);
    await started;
    if (writing) check(`${name}: ${writing} chats really receiving text`, written.filter((n) => n > 100).length === writing, written);
    return r;
  }

  step("adding the folder");
  const cwd = await h.addFolder();
  await ev(`(() => { [...document.querySelectorAll("button")].find((e) => /skip setup/i.test(e.textContent))?.click(); return 1; })()`);
  const store = path.join(h.home, ".claude/projects/stress");
  fs.mkdirSync(store, { recursive: true });
  for (let i = 0; i < CHATS; i++) {
    step(`opening terminal ${i + 1}`);
    ids.push(await h.newTerminal(cwd));
    sessions.push(randomUUID());
    fs.writeFileSync(path.join(store, `${sessions[i]}.jsonl`), longSession(sessions[i], cwd, JSON.parse(process.env.SESSION ?? "{}")));
  }
  step("moving the terminals to chats");
  await chats(`const { moveManagerToChat } = await import("/src/actions/managerChatMode.ts"); const ids = ${JSON.stringify(ids)}, sessions = ${JSON.stringify(sessions)};
    for (const p of P.getState().projects) for (const w of p.worktrees) for (const t of w.terminals) { const i = ids.indexOf(t.id); if (i >= 0) { P.getState().updateTerminalPosition(p.id, w.id, t.id, i * 660, 0); P.getState().setTerminalChatMode(p.id, w.id, t.id, false, sessions[i]); } }
    for (const id of ids) { window.__moving = id; await moveManagerToChat(id); } C.getState().setViewport({ x: 60, y: 60, scale: 0.6 }); return 1;`);
  step("waiting for the chats to be drawn");
  await until("the chats drawn", () => ev(`document.querySelectorAll("[data-msg-id]").length >= ${CHATS * 10}`), 20_000);
  await wait(1500);
  const say = (id, text) => ev(`window.feynest.chat.send(${JSON.stringify(id)}, ${JSON.stringify(text)}).then(() => 1)`);
  const quiet = (id) => until("the turn over", () => chats(`const s = await window.feynest.chat.snapshot(${JSON.stringify(id)}); return !S.getState().transcripts[${JSON.stringify(id)}]?.running && s.events.at(-1)?.kind !== "user_message";`), 60_000, 100);
  console.log("drawn", await ev(`JSON.stringify({ messages: document.querySelectorAll("[data-msg-id]").length, elements: document.querySelectorAll("*").length })`), "memory", JSON.stringify(memory()));

  if (mode === "stress") {
    const fullOnly = process.env.ONLY === "full";
    if (!fullOnly) {
      await wait(4000); // What opening the chats started has ended by then.
      const idle = await measure("long chats, idle", 5);
      check("idle: under 5%", idle.window < 5, idle.window);
    }
    const one = fullOnly ? null : await measure("1 agent writing", 6, 1, () => say(ids[0], "stream 30 6"));
    if (one) await quiet(ids[0]);
    const everyone = (text) => () => Promise.all(ids.map((id) => say(id, text)));
    const all = fullOnly ? null : await measure(`${CHATS} agents writing`, 6, CHATS, everyone("stream 30 6"));
    step("waiting for the turns to end");
    if (all) for (const id of ids) await quiet(id);
    step("opening tiles");
    const page = `<!doctype html><style>@keyframes s{to{transform:rotate(1turn)}}div{width:90px;height:90px;border:9px solid #09f;border-top-color:#eee;border-radius:50%;animation:s 1s linear infinite}</style><div></div>${"<p>Words on a page.</p>".repeat(200)}`;
    const site = http.createServer((_, r) => r.writeHead(200, { "content-type": "text/html" }).end(page)).listen(0, "127.0.0.1");
    await new Promise((r) => site.on("listening", r));
    for (let i = 0; i < 4; i++) await ev(`window.__tcApi.addBrowserCard("http://127.0.0.1:${site.address().port}/${i}", ${i * 820}, 900)`);
    await wait(3000);
    step("starting to pan");
    const still = await chats("return JSON.stringify(C.getState().viewport);");
    // Wheel events on the canvas, as a trackpad sends them.
    await ev(`(() => { const on = document.querySelector("[data-canvas-surface]"); let i = 0; window.__pan = true; (function f() { if (!window.__pan) return; i++; on.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, clientX: innerWidth / 2, clientY: innerHeight / 2, deltaX: i % 120 < 60 ? 12 : -12, deltaY: i % 60 < 30 ? 6 : -6 })); requestAnimationFrame(f); })(); return 1; })()`);
    const full = await measure(`${CHATS} agents writing, 4 tiles, canvas moving`, 6, CHATS, everyone("stream 30 6"));
    await ev("window.__pan = false");
    check("the canvas really moved", (await chats("return JSON.stringify(C.getState().viewport);")) !== still);
    console.log("memory", JSON.stringify(memory()));
    for (const r of [one, all, full].filter((x) => x && steady(x.name))) {
      check(`${r.name}: window under 60%`, r.window < 60, `${r.window}%`);
      check(`${r.name}: no script over 50 ms`, r.maxTask <= 50, `${r.maxTask} ms`);
      check(`${r.name}: answers within 100 ms`, r.answersMs <= 100, `${r.answersMs} ms`);
    }
    site.close();
  } else if (mode === "tools") {
    for (let round = 1; round <= 4; round++) {
      const t = Date.now();
      await say(ids[0], "tools 150 2000");
      await quiet(ids[0]);
      console.log(`round ${round}: 150 tool calls drawn in ${Date.now() - t} ms`, JSON.stringify(await settled()));
    }
    await say(ids[0], "tools 150 2000 20");
    await wait(800);
    const r = await measure("a turn with 20 tool calls a second", 5);
    check("tool calls: window under 60%", r.window < 60, `${r.window}%`);
  } else if (mode === "huge") {
    for (const size of [1e6, 1e7]) {
      const t = Date.now();
      await say(ids[0], `huge ${size}`);
      await quiet(ids[0]);
      console.log(`a ${size / 1e6} MB tool result: ${Date.now() - t} ms`, JSON.stringify(await settled()));
    }
    await say(ids[0], "stream 30 9 5 120000");
    await wait(2500);
    const long = await measure("a reply already 120,000 letters long", 5);
    check("a very long reply: window under 60%", long.window < 60, `${long.window}%`);
    await quiet(ids[0]);
    await say(ids[1], "stream 300 7");
    await wait(1200);
    await measure("300 pieces a second", 4);
  } else if (mode === "leaks") {
    console.log("before", JSON.stringify(await settled()));
    for (let round = 1; round <= 3; round++) {
      for (const id of ids) await say(id, "stream 60 4");
      for (const id of ids) await quiet(id);
      console.log(`after round ${round} of writing`, JSON.stringify(await settled()));
    }
    const count = "return Object.keys(S.getState().transcripts).length;";
    await chats(`setTimeout(() => { for (const p of P.getState().projects) for (const w of p.worktrees) for (const t of [...w.terminals]) P.getState().removeTerminal(p.id, w.id, t.id); }, 50); return 1;`);
    await wait(2000);
    const left = await chats(count);
    console.log("chats closed", JSON.stringify(await settled()));
    check("closed chats leave nothing behind", left === 0, left);
  } else if (mode === "break") {
    // Things done to the app while its agents write.
    const everyone = (seconds) => Promise.all(ids.map((id) => say(id, `stream 30 ${seconds}`)));
    /** What the window holds of each chat must be what main's record gives. */
    const matches = () => chats(`const { replayChat } = await import("/shared/chat-transcript.ts"); const text = (t) => (t?.messages ?? []).map((m) => (m.parts ?? []).map((p) => p.text ?? "").join("|") + (m.text ?? "")).join("\\n");
      return Promise.all(${JSON.stringify(ids)}.map(async (id) => { const s = await window.feynest.chat.snapshot(id); await new Promise((r) => setTimeout(r, 50)); const a = text(S.getState().transcripts[id]), b = text(replayChat(s.events)); if (a === b && a.length > 1000) return true; let i = 0; while (i < a.length && a[i] === b[i]) i++;
        return { window: a.length, record: b.length, at: i, windowHas: a.slice(i - 20, i + 60), recordHas: b.slice(i - 20, i + 60), events: s.events.length, messages: [S.getState().transcripts[id]?.messages.length, replayChat(s.events).messages.length] }; }));`);
    const same = async (name) => { const got = await matches(); check(`${name}: chats match their record`, got.every((x) => x === true), got); };
    const site = http.createServer((q, r) => r.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><p>${q.url}</p>`.repeat(50))).listen(0, "127.0.0.1");
    await new Promise((r) => site.on("listening", r));
    const guests = pages().length;
    const results = [];
    const all = process.env.ONLY !== "switch";
    if (all) results.push(await measure("tiles opened and closed", 7, CHATS, async () => {
      await everyone(7);
      for (let round = 0; round < 3; round++) {
        await ev(`(() => { window.__tiles = [0,1,2,3].map((i) => window.__tcApi.addBrowserCard("http://127.0.0.1:${site.address().port}/${round}-" + i, i * 820, 900)); return 1; })()`);
        await wait(1300);
        await chats(`for (const id of Object.keys(B.getState().cards)) B.getState().removeCard(id); return 1;`);
        await wait(300);
      }
    }));
    for (const id of ids) await quiet(id);
    await same("tiles");
    await until("closed tiles' processes gone", () => pages().length <= guests + 1, 10_000).catch(() => {});
    check("closed tiles leave no processes", pages().length <= guests + 1, `${guests} before, ${pages().length} after`);

    const first = await ev("window.__tcApi.getActiveCanvasId()");
    await chats(`R.getState().createCanvas("Other"); return 1;`);
    await wait(600);
    const other = await ev("window.__tcApi.getActiveCanvasId()");
    check("a second workdesk is open", other !== first);
    await chats(`setTimeout(() => R.getState().switchCanvas(${JSON.stringify(first)}), 0); return 1;`);
    await wait(600);
    results.push(await measure("workdesks switched", 7, CHATS, async () => {
      await everyone(7);
      for (let i = 0; i < 12; i++) {
        await chats(`setTimeout(() => { const t = performance.now(); R.getState().switchCanvas(${JSON.stringify(i % 2 ? first : other)}); requestAnimationFrame(() => requestAnimationFrame(() => (window.__switches ??= []).push(Math.round(performance.now() - t)))); }, 0); return 1;`);
        await wait(400);
      }
    }));
    console.log("switches ms", await ev("JSON.stringify(window.__switches)"));
    check("every switch happened", (await ev("window.__switches.length")) === 12);
    for (const id of ids) await quiet(id);
    await same("switching");

    if (!all) return site.close();

    // A question while the others write.
    await Promise.all(ids.slice(1).map((id) => say(id, "stream 30 4")));
    await wait(500);
    const t = performance.now();
    await say(ids[0], "ask");
    await until("the question shown", () => chats(`return (S.getState().transcripts[${JSON.stringify(ids[0])}]?.approvals ?? []).length > 0;`), 5000, 10);
    console.log("a question shows after ms", Math.round(performance.now() - t));
    const request = await chats(`return S.getState().transcripts[${JSON.stringify(ids[0])}].approvals[0].requestId;`);
    await ev(`window.feynest.chat.answer(${JSON.stringify(ids[0])}, ${JSON.stringify(request)}, "allow_once")`).then((r) => console.log("answer taken", JSON.stringify(r)));
    await wait(500);
    console.log("then", await chats(`return JSON.stringify(S.getState().transcripts[${JSON.stringify(ids[0])}].messages.slice(-2)).slice(-500);`));
    await until("the answer reached the agent", () => chats(`return JSON.stringify(S.getState().transcripts[${JSON.stringify(ids[0])}].messages.at(-1)).includes("answered allow");`), 5000, 20);
    check("a question asked and answered while others write", true);
    for (const id of ids) await quiet(id);

    // The window reloaded in the middle of three replies.
    await everyone(7);
    await wait(1500);
    await send("Page.reload");
    await wait(1500);
    await until("the window back", () => ev("!!window.__tcApi").catch(() => false), 20_000);
    await until("the chats back", () => chats(`return ${JSON.stringify(ids)}.every((id) => (S.getState().transcripts[id]?.messages.length ?? 0) > 5);`).catch(() => false), 15_000);
    console.log("writing again after the reload", JSON.stringify(await letters()));
    for (const id of ids) await quiet(id);
    await same("reload, nothing doubled or missing");

    // A chat closed in the middle of its reply.
    await everyone(5);
    await wait(1200);
    await chats(`setTimeout(() => { for (const p of P.getState().projects) for (const w of p.worktrees) for (const t of [...w.terminals]) if (t.id === ${JSON.stringify(ids[0])}) P.getState().removeTerminal(p.id, w.id, t.id); }, 0); return 1;`);
    await wait(2500);
    check("a chat closed mid-reply stays closed", await chats(`return !(${JSON.stringify(ids[0])} in S.getState().transcripts);`));
    for (const id of ids.slice(1)) await quiet(id);
    for (const r of results.filter((x) => steady(x.name))) { check(`${r.name}: window under 60%`, r.window < 60, `${r.window}%`); check(`${r.name}: answers within 100 ms`, r.answersMs <= 100, `${r.answersMs} ms`); check(`${r.name}: no script over 50 ms`, r.maxTask <= 50, `${r.maxTask} ms`); }
    site.close();
  } else if (mode === "soak") {
    const minutes = Number(process.env.MINUTES) || 5;
    for (let m = 1; m <= minutes; m++) {
      for (const id of ids) await say(id, "stream 30 50");
      await wait(1000);
      await measure(`minute ${m}`, 48);
      for (const id of ids) await quiet(id);
      console.log("settled", JSON.stringify(await settled()));
    }
  }
}

function hottest(profile) {
  const by = new Map(profile.nodes.map((n) => [n.id, n])), parent = new Map(), self = new Map(), ours = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const add = (m, k, ms) => m.set(k, (m.get(k) ?? 0) + ms);
  profile.samples.forEach((id, i) => {
    const ms = profile.timeDeltas[i] / 1000, f = by.get(id).callFrame;
    if (f.functionName === "(idle)") return;
    add(self, `${f.functionName || "(anon)"} ${f.url.split("/").pop().split("?")[0]}:${f.lineNumber + 1}`, ms);
    const seen = new Set();
    for (let a = id; a !== undefined; a = parent.get(a)) {
      const g = by.get(a).callFrame;
      if (!/\/(src|shared)\//.test(g.url) || !g.functionName || seen.has(g.functionName)) continue;
      seen.add(g.functionName);
      add(ours, g.functionName, ms);
    }
  });
  // Which of our components draw, and which stores wake them.
  const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${Math.round(v)} ${k}`).join(" | ");
  return `  self ms: ${top(self, 14)}\n  ours ms (with what they call): ${top(ours, 24)}`;
}

const limit = setTimeout(async () => { console.error(`Stopped at the ${LIMIT_S} s limit`); await stuck().catch(() => {}); await h.stop(); process.exit(1); }, LIMIT_S * 1000);
let broke = false;
try { await main(); } catch (error) { broke = true; console.error(error?.stack ?? error); }
console.log("speed check ms", speed());
clearTimeout(limit);
await h.stop();
fs.rmSync(h.RUN, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
if (held.length) console.log("NOT JUDGED, the Mac itself stalled during:", held.join(", "));
process.exit(broke || failed().length ? 1 : held.length ? 2 : 0);
