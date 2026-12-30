#!/usr/bin/env node
/**
 * Evidence-first PTY latency trace (Phase 2 §3.4).
 *
 * Measures key-to-paint and output-to-paint latency at p50, p95, and p99
 * plus main-process CPU usage across 1, 8, and 24 concurrent PTY streams under
 * quiet, chatty, and flooding workloads, modelling the 8 ms OutputBatcher
 * boundary before any tuning decision is made.
 *
 * Usage:
 *   node scripts/pty-latency-trace.mjs
 *   node scripts/pty-latency-trace.mjs --ptys 1,8,24 --loads quiet,chatty,flooding --duration-ms 400 --json
 */

import { performance } from "node:perf_hooks";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

const DEFAULT_PTY_COUNTS = [1, 8, 24];
const DEFAULT_LOADS = ["quiet", "chatty", "flooding"];
const DEFAULT_DURATION_MS = 350;
const DEFAULT_BATCH_MS = 8;

const LOAD_PROFILES = {
  quiet: { intervalMs: 120, chunkBytes: 32, chunksPerTick: 1 },
  chatty: { intervalMs: 25, chunkBytes: 256, chunksPerTick: 2 },
  flooding: { intervalMs: 4, chunkBytes: 2048, chunksPerTick: 4 },
};

export function computePercentiles(samples) {
  if (!samples || samples.length === 0) {
    return { p50: 0, p95: 0, p99: 0, count: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (q) => {
    const idx = Math.min(
      sorted.length - 1,
      Math.max(0, Math.ceil(q * sorted.length) - 1),
    );
    return Number(sorted[idx].toFixed(3));
  };
  return {
    p50: pick(0.5),
    p95: pick(0.95),
    p99: pick(0.99),
    count: sorted.length,
  };
}

class TraceOutputBatcher {
  constructor(batchMs, onFlush) {
    this.batchMs = batchMs;
    this.onFlush = onFlush;
    this.pending = new Map();
    this.timer = null;
  }

  push(ptyId, payload) {
    let list = this.pending.get(ptyId);
    if (!list) {
      list = [];
      this.pending.set(ptyId, list);
    }
    list.push(payload);
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.batchMs);
    }
  }

  flush() {
    this.timer = null;
    for (const [ptyId, items] of this.pending) {
      this.onFlush(ptyId, items);
    }
    this.pending.clear();
  }

  dispose() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.flush();
  }
}

export async function runSingleScenario({
  ptyCount,
  load,
  durationMs = DEFAULT_DURATION_MS,
  batchMs = DEFAULT_BATCH_MS,
}) {
  const profile = LOAD_PROFILES[load];
  if (!profile) {
    throw new Error(`Unknown load profile: ${load}`);
  }

  const keyToPaintSamples = [];
  const outputToPaintSamples = [];
  const payloadChunk = "x".repeat(profile.chunkBytes);

  const streams = Array.from({ length: ptyCount }, (_, idx) => ({
    id: idx + 1,
    stream: new PassThrough(),
  }));

  const batcher = new TraceOutputBatcher(batchMs, (_ptyId, items) => {
    const paintedAt = performance.now();
    for (const item of items) {
      const elapsed = Math.max(0, paintedAt - item.createdAt);
      if (item.kind === "key") {
        keyToPaintSamples.push(elapsed);
      } else {
        outputToPaintSamples.push(elapsed);
      }
    }
  });

  for (const entry of streams) {
    entry.stream.on("data", (buf) => {
      const text = buf.toString("utf8");
      const lines = text.split("\n").filter(Boolean);
      for (const line of lines) {
        const sep = line.indexOf("|");
        if (sep < 0) continue;
        const kind = line.slice(0, sep);
        const sep2 = line.indexOf("|", sep + 1);
        const ts = Number(line.slice(sep + 1, sep2 < 0 ? undefined : sep2));
        if (Number.isFinite(ts)) {
          batcher.push(entry.id, { kind, createdAt: ts });
        }
      }
    });
  }

  const cpuBefore = process.cpuUsage();
  const wallStart = performance.now();

  const keyIntervalMs = 20;
  const keyTimer = setInterval(() => {
    const now = performance.now();
    streams[0].stream.write(`key|${now}|k\n`);
  }, keyIntervalMs);

  const loadTimer = setInterval(() => {
    const now = performance.now();
    for (const entry of streams) {
      for (let i = 0; i < profile.chunksPerTick; i += 1) {
        entry.stream.write(`out|${now}|${payloadChunk}\n`);
      }
    }
  }, profile.intervalMs);

  await new Promise((resolve) => setTimeout(resolve, durationMs));

  clearInterval(keyTimer);
  clearInterval(loadTimer);
  // Allow one final batch window to flush pending samples cleanly.
  await new Promise((resolve) => setTimeout(resolve, batchMs * 2 + 5));
  batcher.dispose();
  for (const entry of streams) {
    entry.stream.end();
  }

  const wallElapsedMs = Math.max(1, performance.now() - wallStart);
  const cpuDiff = process.cpuUsage(cpuBefore);
  const cpuTotalMs = (cpuDiff.user + cpuDiff.system) / 1000;
  const mainCpuPercent = Number(((cpuTotalMs / wallElapsedMs) * 100).toFixed(2));

  const keyToPaint = computePercentiles(keyToPaintSamples);
  const outputToPaint = computePercentiles(outputToPaintSamples);

  return {
    ptyCount,
    load,
    batchMs,
    durationMs: Math.round(wallElapsedMs),
    keyToPaint,
    outputToPaint,
    mainCpuPercent,
    batcherDominatesP95: keyToPaint.p95 >= batchMs * 0.75 && keyToPaint.p95 <= batchMs * 2.5,
  };
}

export async function runLatencyTrace({
  ptyCounts = DEFAULT_PTY_COUNTS,
  loads = DEFAULT_LOADS,
  durationMs = DEFAULT_DURATION_MS,
  batchMs = DEFAULT_BATCH_MS,
} = {}) {
  const results = [];
  for (const ptyCount of ptyCounts) {
    for (const load of loads) {
      results.push(
        await runSingleScenario({ ptyCount, load, durationMs, batchMs }),
      );
    }
  }
  return {
    recordedAt: new Date().toISOString(),
    platform: process.platform,
    nodeVersion: process.version,
    batchMs,
    results,
  };
}

function parseArgs(argv) {
  const out = {
    ptyCounts: DEFAULT_PTY_COUNTS,
    loads: DEFAULT_LOADS,
    durationMs: DEFAULT_DURATION_MS,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      out.json = true;
    } else if (arg === "--ptys" && argv[i + 1]) {
      out.ptyCounts = argv[++i]
        .split(",")
        .map((v) => Number(v.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
    } else if (arg === "--loads" && argv[i + 1]) {
      out.loads = argv[++i]
        .split(",")
        .map((v) => v.trim())
        .filter((v) => v in LOAD_PROFILES);
    } else if (arg === "--duration-ms" && argv[i + 1]) {
      const n = Number(argv[++i]);
      if (Number.isFinite(n) && n >= 50) out.durationMs = n;
    }
  }
  return out;
}

function formatTable(report) {
  const lines = [
    `PTY Latency Trace (${report.platform}, Node ${report.nodeVersion}, OutputBatcher=${report.batchMs}ms)`,
    "",
    "| PTYs | Load     | Key p50 | Key p95 | Key p99 | Out p50 | Out p95 | Out p99 | Main CPU % |",
    "| ---: | -------- | ------: | ------: | ------: | ------: | ------: | ------: | ---------: |",
  ];
  for (const r of report.results) {
    lines.push(
      `| ${String(r.ptyCount).padStart(4)} | ${r.load.padEnd(8)} | ${r.keyToPaint.p50.toFixed(2).padStart(7)} | ${r.keyToPaint.p95.toFixed(2).padStart(7)} | ${r.keyToPaint.p99.toFixed(2).padStart(7)} | ${r.outputToPaint.p50.toFixed(2).padStart(7)} | ${r.outputToPaint.p95.toFixed(2).padStart(7)} | ${r.outputToPaint.p99.toFixed(2).padStart(7)} | ${r.mainCpuPercent.toFixed(1).padStart(10)} |`,
    );
  }
  return lines.join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const opts = parseArgs(process.argv.slice(2));
  runLatencyTrace(opts)
    .then((report) => {
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      } else {
        process.stdout.write(`${formatTable(report)}\n`);
      }
    })
    .catch((err) => {
      process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
