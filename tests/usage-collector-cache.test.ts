import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Usage re-reads only what changed, and never holds the app up while it does. */

const home = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-usage-cache-"));
process.env.HOME = home;
for (const key of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "KIMI_SHARE_DIR", "WUU_HOME"]) delete process.env[key];
const usage = await import("../electron/usage-collector.ts");
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const dir = path.join(home, ".claude", "projects", "-tmp-demo");
fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(path.join(home, ".feynest"));

const at = (daysAgo: number): Date => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, 0, 0, 30);
};
const key = (daysAgo: number): string => {
  const d = at(daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const call = (daysAgo: number, id: string, output = 100): string =>
  JSON.stringify({
    type: "assistant",
    timestamp: at(daysAgo).toISOString(),
    requestId: `r-${id}`,
    cwd: "/tmp/demo",
    message: { id: `m-${id}`, model: "claude-opus-4-6", usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
  });
const write = (name: string, lines: string[]): string => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
};
const reset = () => {
  for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
  usage.invalidateUsageSummaryCache();
  usage.clearUsageFileCache();
};
const reads = () => usage.usageFileCacheStats().reads;

test("overlapping ranges read each unchanged log once", async () => {
  reset();
  write("a.jsonl", [call(5, "a5"), call(1, "a1")]);
  write("b.jsonl", [call(3, "b3")]);
  const start = reads();
  const week = await usage.collectUsageRange(key(6), key(0));
  assert.equal(week.totalOutput, 300);
  assert.equal(reads() - start, 2);

  const month = await usage.collectUsageRange(key(29), key(0));
  assert.equal(month.totalOutput, 300);
  assert.equal((await usage.collectUsage(key(1))).totalOutput, 100);
  assert.equal(reads() - start, 2, "a second range and a day came from what was already read");
});

test("a log that grew is read again, and only that one", async () => {
  reset();
  const a = write("a.jsonl", [call(1, "a1")]);
  write("b.jsonl", [call(1, "b1")]);
  await usage.collectUsageRange(key(6), key(0));
  const start = reads();
  fs.appendFileSync(a, `${call(0, "a0", 700)}\n`);
  usage.invalidateUsageSummaryCache();
  const next = await usage.collectUsageRange(key(6), key(0));
  assert.equal(next.totalOutput, 900);
  assert.equal(reads() - start, 1);
});

test("a log of the same size written at another time is read again", async () => {
  reset();
  const a = write("a.jsonl", [call(1, "a1", 100)]);
  await usage.collectUsageRange(key(6), key(0));
  fs.writeFileSync(a, `${call(1, "a1", 900)}\n`);
  fs.utimesSync(a, new Date(), new Date(Date.now() + 5_000));
  usage.invalidateUsageSummaryCache();
  assert.equal((await usage.collectUsageRange(key(6), key(0))).totalOutput, 900);
});

test("the heatmap doesn't read again what a range already read, and agrees with it", async () => {
  reset();
  write("a.jsonl", [call(5, "a5"), call(1, "a1")]);
  const week = await usage.collectUsageRange(key(6), key(0));
  const start = reads();
  const heatmap = await usage.collectHeatmapData();
  assert.equal(reads() - start, 0);
  assert.equal(heatmap[key(1)].tokens + heatmap[key(5)].tokens, week.totalInput + week.totalOutput);
});

test("two askers share one read", async () => {
  reset();
  write("a.jsonl", [call(1, "a1")]);
  const start = reads();
  await Promise.all([usage.collectUsageRange(key(6), key(0)), usage.collectUsageRange(key(6), key(0))]);
  assert.equal(reads() - start, 1);
});

test("a long line, a cut-off last line and split characters don't lose what's around them", async () => {
  reset();
  const file = path.join(dir, "a.jsonl");
  const long = JSON.stringify({ type: "user", timestamp: at(1).toISOString(), message: { content: "é🙂".repeat(900_000) } });
  fs.writeFileSync(file, `${call(1, "a")}\n${long}\n${call(1, "b")}\n{"type":"assistant","usage`);
  assert.equal((await usage.collectUsageRange(key(6), key(0))).totalOutput, 200);
});

test("pre-warming fills Usage without holding the app up", async () => {
  reset();
  for (let i = 0; i < 40; i++) {
    write(`s${i}.jsonl`, Array.from({ length: 1_500 }, (_, n) => call(n % 25, `${i}-${n}`)));
  }
  // How often the app got a turn. Reading a file at a time without stopping gives it almost none.
  let turns = 0;
  const beat = setInterval(() => { turns += 1; }, 1);
  await usage.prewarmUsage();
  clearInterval(beat);
  assert.ok(turns >= 10, `the app got ${turns} turns`);

  // Today-only prewarm caches today's summary and releases temporary parsed file records.
  const afterPrewarm = usage.usageFileCacheStats();
  assert.equal(afterPrewarm.records, 0, "prewarm releases parsed file records after caching today");
  assert.ok(afterPrewarm.records <= usage.PARSED_RECORDS_MAX);

  const startToday = reads();
  const today = await usage.collectUsage(key(0));
  assert.equal(today.totalOutput, 40 * (1_500 / 25) * 100);
  assert.equal(reads() - startToday, 0, "today's summary is served from the prewarmed cache");

  // Historical ranges still compute full totals while bounding cached parsed records <= PARSED_RECORDS_MAX.
  const month = await usage.collectUsageRange(key(29), key(0));
  assert.equal(month.totalOutput, 40 * 1_500 * 100);
  const afterMonth = usage.usageFileCacheStats();
  assert.ok(
    afterMonth.records <= usage.PARSED_RECORDS_MAX,
    `expected parsedRecords <= ${usage.PARSED_RECORDS_MAX}, got ${afterMonth.records}`,
  );
});
