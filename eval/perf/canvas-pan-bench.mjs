#!/usr/bin/env node
/**
 * Panning and zooming a heavy canvas: frame times, main-thread cost, and how
 * many page processes a zoom starts. Isolated dev app (harness.mjs), fake
 * agents, local artifacts: no model, no network, never the installed app.
 *
 *   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN -u CLAUDECODE node eval/perf/canvas-pan-bench.mjs [label]
 *
 * It runs React's development build, so read the numbers against another run
 * of this script, not as what the packaged app costs.
 */
import fs from "node:fs";
import path from "node:path";
import { createHarness, processes, footprintMb, checks, wait, until } from "./harness.mjs";

const TERMINALS = Number(process.env.BENCH_TERMINALS ?? 12);
const ARTIFACTS = Number(process.env.BENCH_ARTIFACTS ?? 16);
const label = process.argv[2] ?? "run";

const COLS = 6;
const PITCH = { x: 760, y: 620 };

function writeArtifact(repo, i) {
  const dir = path.join(repo, "artifacts", `bench-${i}`);
  fs.mkdirSync(dir, { recursive: true });
  const rows = Array.from({ length: 200 }, (_, r) => `<li>Row ${r} of artifact ${i}</li>`).join("");
  fs.writeFileSync(path.join(dir, "index.html"), `<!doctype html><meta charset="utf-8"><title>Bench ${i}</title><body style="font-family:system-ui"><h1>Bench ${i}</h1><ul>${rows}</ul></body>`);
  const manifest = { schema: "feynest/artifact/v1", id: `bench-${i}`, title: `Bench ${i}`, kind: "page", entry: "index.html", version: 1, size: 8000, updatedAt: Date.now() };
  fs.writeFileSync(path.join(dir, "artifact.json"), JSON.stringify(manifest, null, 2));
  return path.join(dir, "artifact.json");
}

/** One CDP session on the app's window, kept open for profiling and input. */
async function session(h) {
  const list = await (await fetch(`http://127.0.0.1:${h.cdpPort}/json/list`)).json();
  const target = list.find((t) => t.type === "page" && t.url.includes(`:${h.vitePort}`));
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let n = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    const w = waiting.get(d.id);
    if (!w) return;
    waiting.delete(d.id);
    if (d.error) w.reject(new Error(d.error.message)); else w.resolve(d.result);
  };
  return {
    send: (method, params = {}) => new Promise((resolve, reject) => { const id = ++n; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); }),
    close: () => ws.close(),
  };
}

const pct = (sorted, p) => (sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] * 10) / 10 : 0);

/** Self time by function, busiest first, idle left out. */
function hottest(profile, top = 18) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map();
  let busy = 0;
  profile.samples.forEach((id, i) => {
    const node = byId.get(id);
    const { functionName, url, lineNumber } = node.callFrame;
    if (functionName === "(idle)") return;
    const ms = profile.timeDeltas[i] / 1000;
    busy += ms;
    const key = `${functionName || "(anonymous)"} ${url.split("/").pop().split("?")[0]}:${lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + ms);
  });
  return { busyMs: Math.round(busy), top: [...self].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => `${v.toFixed(0).padStart(6)} ms  ${k}`) };
}

/** Time under each of the app's own components (and what they call), busiest first. */
function components(profile, top = 14) {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const parent = new Map();
  for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
  const total = new Map();
  profile.samples.forEach((id, i) => {
    const seen = new Set();
    for (let at = id; at !== undefined; at = parent.get(at)) {
      const { functionName, url } = byId.get(at).callFrame;
      if (!/\.tsx/.test(url) || !/^[A-Z]/.test(functionName) || seen.has(functionName)) continue;
      seen.add(functionName);
      total.set(functionName, (total.get(functionName) ?? 0) + profile.timeDeltas[i] / 1000);
    }
  });
  return [...total].sort((a, b) => b[1] - a[1]).slice(0, top).map(([k, v]) => `${v.toFixed(0).padStart(6)} ms  ${k}`);
}

/** Drives the canvas from inside the page, one step a frame, and times the frames. */
const gesture = (body, frames) => `new Promise((resolve) => {
  const surface = document.querySelector('[data-canvas-surface]');
  const cx = innerWidth / 2, cy = innerHeight / 2;
  const wheel = (o) => surface.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: cx, clientY: cy, ...o }));
  const longTasks = [];
  const po = new PerformanceObserver((l) => { for (const e of l.getEntries()) longTasks.push(e.duration); });
  po.observe({ entryTypes: ['longtask'] });
  const deltas = [];
  let last = performance.now(), i = 0;
  const step = (now) => {
    deltas.push(now - last); last = now;
    if (i >= ${frames}) { setTimeout(() => { po.disconnect(); resolve({ deltas: deltas.slice(1), longTasks }); }, 300); return; }
    ${body}
    i += 1;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
})`;

async function main() {
  setTimeout(() => { console.error("The benchmark took over 3 minutes: stopping."); process.exit(1); }, 180_000).unref();
  const h = createHarness("canvas-pan-bench");
  const { check, failed } = checks();
  const out = { label, terminals: TERMINALS, artifacts: ARTIFACTS };
  const appProcs = () => processes(new RegExp(h.userData.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const pages = () => appProcs().filter((p) => p.command.includes("--type=renderer"));
  const memory = () => Math.round(appProcs().reduce((sum, p) => sum + (footprintMb(p.pid) ?? p.rssMb), 0));
  try {
    h.makeRepo();
    const manifests = Array.from({ length: ARTIFACTS }, (_, i) => writeArtifact(h.repo, i));
    await h.launch("bench");
    const cwd = await h.addFolder();
    const ids = [];
    for (let i = 0; i < TERMINALS; i += 1) ids.push(await h.newTerminal(cwd, "claude"));
    // Main knows a folder once the workdesk is saved; tiles outside one don't load.
    await h.saved([ids[0]]);
    // A grid: terminals above (wired in pairs), artifacts below.
    await h.ui(`(async () => {
      const { useProjectStore } = await import('/src/stores/projectStore.ts');
      const { useFileTileStore } = await import('/src/stores/fileTileStore.ts');
      const ids = ${JSON.stringify(ids)};
      for (const p of useProjectStore.getState().projects) for (const w of p.worktrees) for (const t of w.terminals) {
        const i = ids.indexOf(t.id);
        if (i >= 0) useProjectStore.getState().updateTerminalPosition(p.id, w.id, t.id, (i % ${COLS}) * ${PITCH.x}, Math.floor(i / ${COLS}) * ${PITCH.y});
      }
      const top = Math.ceil(ids.length / ${COLS}) * ${PITCH.y};
      ${JSON.stringify(manifests)}.forEach((path, i) => useFileTileStore.getState().add(path, { x: (i % ${COLS}) * ${PITCH.x}, y: top + Math.floor(i / ${COLS}) * ${PITCH.y}, w: 640, h: 460 }));
      const { createConnectionInScene } = await import('/src/actions/sceneConnectionActions.ts');
      for (let i = 0; i + 1 < ids.length; i += 2) createConnectionInScene({ kind: 'terminal', id: ids[i] }, { kind: 'terminal', id: ids[i + 1] }, { announce: false });
      return true;
    })()`);
    const view = (x, y, scale) => h.ui(`(async () => { const { useCanvasStore } = await import('/src/stores/canvasStore.ts'); useCanvasStore.getState().setViewport({ x: ${x}, y: ${y}, scale: ${scale} }); return true; })()`);
    await view(0, -Math.ceil(TERMINALS / COLS) * PITCH.y + 300, 1);
    const shown = "({ artifacts: document.querySelectorAll('[data-artifact-tile]:not([data-artifact-tile=\"\"])').length, frames: document.querySelectorAll('[data-artifact-frame]').length })";
    await until("the artifacts to be read", async () => (await h.ui(shown)).artifacts === ARTIFACTS, 20_000);
    await wait(5000);

    const tiles = await h.ui(shown);
    check("the scene is on the canvas", tiles.artifacts === ARTIFACTS, tiles);
    out.settled = { livePages: tiles.frames, renderers: pages().length, memoryMb: memory() };

    const cdp = await session(h);
    // Behind another window macOS stops the frames; this keeps them coming.
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
    const run = async (name, body, frames) => {
      await cdp.send("Profiler.start");
      const r = await cdp.send("Runtime.evaluate", { expression: gesture(body, frames), awaitPromise: true, returnByValue: true });
      const { profile } = await cdp.send("Profiler.stop");
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      const { deltas, longTasks } = r.result.value;
      const sorted = [...deltas].sort((a, b) => a - b);
      const hot = hottest(profile);
      out[name] = { frames: deltas.length, p50Ms: pct(sorted, 50), p95Ms: pct(sorted, 95), maxMs: pct(sorted, 100), over33ms: deltas.filter((d) => d > 33).length, longTasks: longTasks.length, scriptMsPerFrame: Math.round((hot.busyMs / frames) * 10) / 10 };
      console.log(`\n== ${name}`, JSON.stringify(out[name]));
      console.log(hot.top.join("\n"));
      console.log("  by component:");
      console.log(components(profile).join("\n"));
      const slow = deltas.map((d, i) => [i, Math.round(d)]).filter(([, d]) => d > 50);
      if (slow.length > 0) console.log("  frames over 50 ms (frame, ms):", JSON.stringify(slow));
    };

    // There and back, so the view ends where it began.
    await run("pan", "wheel({ deltaX: i % 120 < 60 ? 40 : -40, deltaY: i % 60 < 30 ? 16 : -16 });", 240);
    await wait(1500);
    // Out past the line where tiles become labels, and back, twice.
    const before = new Set(pages().map((p) => p.pid));
    const born = new Set();
    let watching = true;
    const watch = (async () => { while (watching) { for (const p of pages()) if (!before.has(p.pid)) born.add(p.pid); await wait(200); } })();
    await run("zoom", "wheel({ ctrlKey: true, deltaY: i % 120 < 60 ? 6 : -6 });", 240);
    await wait(4000);
    watching = false;
    await watch;
    out.zoom.pagesStarted = born.size;
    out.after = { renderers: pages().length, memoryMb: memory() };
    cdp.close();
    console.log("\nRESULT", JSON.stringify(out, null, 1));
    if (failed().length > 0) process.exitCode = 1;
  } finally {
    await h.stop();
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
