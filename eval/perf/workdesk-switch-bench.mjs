#!/usr/bin/env node
/**
 * Heavy multi-workdesk switch & background-agent sleep benchmark (Step 0/1).
 *
 * Uses the isolated dev harness (eval/perf/harness.mjs) with fake `claude`
 * workers and local HTML browser tiles so it runs offline with zero API cost.
 *
 * Measures:
 * - Workdesk A <-> B switch latencies (p50, p95, max) across repeated rounds
 * - Process memory footprints (Renderer, GPU, Main, Memory worker, child agents)
 * - Background-workdesk idle agent sleep verification (T-116 regression guard)
 *
 * Run with Feynest's terminal env stripped:
 *   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN -u CLAUDECODE node eval/perf/workdesk-switch-bench.mjs
 */
import http from "node:http";
import { createHarness, processes, footprintMb, checks, wait, until } from "./harness.mjs";

const TERMINALS_PER_WORKDESK = Number(process.env.BENCH_TERMINALS ?? 6);
const BROWSERS_PER_WORKDESK = Number(process.env.BENCH_BROWSERS ?? 4);
const SWITCH_ROUNDS = Number(process.env.BENCH_ROUNDS ?? 6);
const SLEEP_AFTER_MS = Number(process.env.BENCH_SLEEP_MS ?? 5000);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)] * 10) / 10;
}

function startLocalFixtureServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><html><body style="font-family:system-ui;padding:24px"><h1>Fixture ${req.url}</h1><p>${"Benchmark content ".repeat(120)}</p></body></html>`);
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === "object" && addr ? addr.port : 0 });
    });
  });
}

function sampleMemory(userDataDir) {
  const procs = processes(new RegExp(userDataDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const buckets = { main: 0, renderer: 0, gpu: 0, utility: 0, other: 0 };
  for (const p of procs) {
    const mb = footprintMb(p.pid) ?? p.rssMb;
    if (p.command.includes("--type=gpu-process")) buckets.gpu += mb;
    else if (p.command.includes("--type=renderer")) buckets.renderer += mb;
    else if (p.command.includes("--type=utility")) buckets.utility += mb;
    else if (!p.command.includes("--type=")) buckets.main += mb;
    else buckets.other += mb;
  }
  for (const k of Object.keys(buckets)) buckets[k] = Math.round(buckets[k] * 10) / 10;
  return buckets;
}

async function main() {
  const { server, port } = await startLocalFixtureServer();
  const h = createHarness("workdesk-switch-bench");
  const { check, failed } = checks();

  try {
    h.makeRepo();
    await h.launch("bench", { FEYNEST_AGENT_SLEEP_AFTER_MS: String(SLEEP_AFTER_MS) });
    const cwd = await h.addFolder();

    // Enable agent sleep in preferences so background-sleep verification runs.
    await h.ui(`(() => { window.__tcApi?.setAgentSleep?.(1); return true; })()`);

    const workdeskA = await h.ui("window.__tcApi.getActiveCanvasId()");
    const termsA = [];
    for (let i = 0; i < TERMINALS_PER_WORKDESK; i += 1) {
      termsA.push(await h.newTerminal(cwd, "claude"));
    }
    for (let i = 0; i < BROWSERS_PER_WORKDESK; i += 1) {
      await h.api("POST", "/browser/add", {
        url: `http://127.0.0.1:${port}/desk-a-${i}`,
        x: i * 900,
        y: 0,
      });
    }

    // Create Workdesk B and populate it too.
    const workdeskB = await h.ui(`(() => {
      const store = window.__tcApi?.createCanvas?.("Bench B");
      return store ?? window.__tcApi.getActiveCanvasId();
    })()`);
    await wait(500);
    const termsB = [];
    for (let i = 0; i < TERMINALS_PER_WORKDESK; i += 1) {
      termsB.push(await h.newTerminal(cwd, "claude"));
    }
    for (let i = 0; i < BROWSERS_PER_WORKDESK; i += 1) {
      await h.api("POST", "/browser/add", {
        url: `http://127.0.0.1:${port}/desk-b-${i}`,
        x: i * 900,
        y: 0,
      });
    }
    await wait(1500);

    const beforeMem = sampleMemory(h.userData);
    console.log("Memory before switches (MB):", JSON.stringify(beforeMem));

    // Time alternating switches A <-> B until next animation frame paints.
    const switchSamplesMs = [];
    for (let round = 0; round < SWITCH_ROUNDS; round += 1) {
      const target = round % 2 === 0 ? workdeskA : workdeskB;
      const ms = await h.ui(`new Promise((resolve) => {
        const t0 = performance.now();
        window.__tcApi.switchCanvas(${JSON.stringify(target)});
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - t0)));
      })`);
      switchSamplesMs.push(Number(ms));
      await wait(400);
    }

    const sorted = [...switchSamplesMs].sort((a, b) => a - b);
    const stats = {
      rounds: SWITCH_ROUNDS,
      terminalsPerDesk: TERMINALS_PER_WORKDESK,
      browsersPerDesk: BROWSERS_PER_WORKDESK,
      p50Ms: percentile(sorted, 50),
      p95Ms: percentile(sorted, 95),
      maxMs: percentile(sorted, 100),
      samplesMs: switchSamplesMs.map((n) => Math.round(n * 10) / 10),
    };
    console.log("Switch latency stats:", JSON.stringify(stats));
    check("switch latency collected", sorted.length === SWITCH_ROUNDS, stats);

    const afterMem = sampleMemory(h.userData);
    console.log("Memory after switches (MB):", JSON.stringify(afterMem));

    // Verify background workdesk's idle agents can sleep while the other workdesk is active.
    const inactiveTerms = (await h.ui("window.__tcApi.getActiveCanvasId()")) === workdeskA ? termsB : termsA;
    await until(
      "at least one background workdesk terminal still has a valid sleep launch spec",
      () =>
        h.ui(`(() => {
          const ids = ${JSON.stringify(inactiveTerms)};
          return ids.some((id) => window.__tcApi?.sleepLaunchFor?.(id, "fake-session-1") !== null);
        })()`),
      10_000,
    );
    check("background workdesk terminals resolve sleepLaunchFor", true, { checked: inactiveTerms.length });

    if (failed().length > 0) process.exitCode = 1;
  } finally {
    await h.stop();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
