import test from "node:test";
import assert from "node:assert/strict";

import {
  buildProcessSnapshotFromEntries,
  createSharedProcessTableReader,
  buildWindowsProcessSnapshot,
  getProcessListCommand,
  parsePsOutput,
  parsePsSnapshot,
  splitCommandLine,
  parseWindowsProcessListOutput,
} from "../electron/process-detector.ts";

const HEADER = "  PID  PPID ARGS\n";

test("detects direct child claude process", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 claude\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "claude");
  assert.equal(results[0].pid, 200);
});

test("detects node /path/to/claude as claude", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 node /usr/local/bin/claude --help\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "claude");
});

test("detects bun /path/to/codex as codex", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 bun /home/user/.bun/bin/codex\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "codex");
});

test("detects npx codex as codex", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 npx codex --flag\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "codex");
});

test("detects bunx opencode as opencode", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 bunx opencode\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "opencode");
});

test("gemini, retired in T-91, is no longer taken for an agent; agy is Antigravity", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 bunx gemini\n";
  assert.deepEqual(parsePsOutput(ps, [100]).map((r) => r.cliType), []);
  const agy = HEADER + "  100     1 /bin/zsh\n" + "  200   100 agy --conversation abc\n";
  assert.deepEqual(parsePsOutput(agy, [100]).map((r) => r.cliType), ["antigravity"]);
});

test("non-CLI child (vim) returns empty result", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 vim somefile.txt\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 0);
});

test("detects grandchild CLI through intermediate process", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 bash\n" +
    "  300   200 claude\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "claude");
  assert.equal(results[0].pid, 300);
});

test("detects CLI through volta/mise shim (deep nesting)", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 /Users/x/.volta/bin/claude\n" +
    "  300   200 node /Users/x/.volta/tools/image/packages/claude/cli.mjs\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 2);
  assert.equal(results[0].cliType, "claude");
  assert.equal(results[0].pid, 200);
});

test("shallowest match comes first in results", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 bash -c codex\n" +
    "  300   200 node /path/to/codex\n" +
    "  400   300 codex\n";

  const results = parsePsOutput(ps, [100]);
  assert.ok(results.length >= 1);
  assert.equal(results[0].cliType, "codex");
});

test("shallow direct child wins over deeper descendant regardless of PID order", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 bash\n" +
    "  300   200 codex\n" +
    "  500   100 claude\n";

  const results = parsePsOutput(ps, [100]);
  assert.ok(results.length >= 2);
  assert.equal(results[0].cliType, "claude");
  assert.equal(results[0].pid, 500);
  assert.equal(results[1].cliType, "codex");
  assert.equal(results[1].pid, 300);
});

test("multiple shell PIDs with different children", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  101     1 /bin/bash\n" +
    "  200   100 claude\n" +
    "  300   101 codex\n";

  const results = parsePsOutput(ps, [100, 101]);
  assert.equal(results.length, 2);
  assert.equal(results[0].cliType, "claude");
  assert.equal(results[1].cliType, "codex");
});

test("detects tmux as direct child", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 tmux new -s main\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "tmux");
});

test("detects lazygit", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 lazygit\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "lazygit");
});

test("detects opencode", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 opencode\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "opencode");
});

test("detects wuu", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 wuu\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "wuu");
});

test("detects wuu --resume as wuu", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 wuu --resume 20260411-143022-abcd\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "wuu");
});

test("returns empty for no matching children", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   999 claude\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 0);
});

test("handles empty ps output", () => {
  const results = parsePsOutput("", [100]);
  assert.equal(results.length, 0);
});

test("node without CLI arg is not detected", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 node server.js\n";

  const results = parsePsOutput(ps, [100]);
  assert.equal(results.length, 0);
});

test("getProcessListCommand uses PowerShell on Windows", () => {
  assert.deepEqual(getProcessListCommand("win32"), {
    command: "powershell.exe",
    args: [
      "-NoProfile",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress",
    ],
  });
});

test("splitCommandLine keeps quoted wrapper command aligned with remaining args", () => {
  assert.deepEqual(
    splitCommandLine("\"C:\\Program Files\\nodejs\\node.exe\" C:\\Users\\foo\\AppData\\Roaming\\npm\\claude"),
    {
      command: "C:\\Program Files\\nodejs\\node.exe",
      rest: "C:\\Users\\foo\\AppData\\Roaming\\npm\\claude",
    },
  );
});

test("parseWindowsProcessListOutput detects node.exe wrapper paths", () => {
  const processes = JSON.stringify([
    { ProcessId: 100, ParentProcessId: 1, CommandLine: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" },
    {
      ProcessId: 200,
      ParentProcessId: 100,
      CommandLine: "\"C:\\Program Files\\nodejs\\node.exe\" C:\\Users\\foo\\AppData\\Roaming\\npm\\claude",
    },
  ]);

  const results = parseWindowsProcessListOutput(processes, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "claude");
});

test("parseWindowsProcessListOutput handles single-object JSON output", () => {
  const processJson = JSON.stringify({
    ProcessId: 200,
    ParentProcessId: 100,
    CommandLine: "C:\\Users\\foo\\bin\\codex.exe --help",
  });

  const results = parseWindowsProcessListOutput(processJson, [100]);
  assert.equal(results.length, 1);
  assert.equal(results[0].cliType, "codex");
});

test("parsePsSnapshot returns descendant commands and foreground tool", () => {
  const ps = HEADER +
    "  100     1 /bin/zsh\n" +
    "  200   100 codex\n" +
    "  300   200 npm run build\n";

  const snapshot = parsePsSnapshot(ps, [100]);
  assert.equal(snapshot.descendantProcesses.length, 2);
  assert.equal(snapshot.descendantProcesses[0].cliType, "codex");
  assert.equal(snapshot.foregroundTool, "npm run build");
});

test("buildProcessSnapshotFromEntries prefers the last non-shell descendant", () => {
  const snapshot = buildProcessSnapshotFromEntries(
    [
      { pid: 100, ppid: 1, args: "/bin/zsh" },
      { pid: 200, ppid: 100, args: "claude" },
      { pid: 300, ppid: 200, args: "python worker.py" },
    ],
    [100],
  );

  assert.equal(snapshot.foregroundTool, "python worker.py");
});

test("buildWindowsProcessSnapshot exposes foreground tool", () => {
  const snapshot = buildWindowsProcessSnapshot(
    JSON.stringify([
      { ProcessId: 100, ParentProcessId: 1, CommandLine: "powershell.exe" },
      { ProcessId: 200, ParentProcessId: 100, CommandLine: "codex.exe" },
      { ProcessId: 300, ParentProcessId: 200, CommandLine: "npm.cmd run lint" },
    ]),
    [100],
  );

  assert.equal(snapshot.descendantProcesses.length, 2);
  assert.equal(snapshot.foregroundTool, "npm.cmd run lint");
});


test("24 terminal monitors share one query per freshness window and observe exits/new jobs", async () => {
  let now = 0;
  let queries = 0;
  let entries = Array.from({ length: 24 }, (_, i) => ({ pid: 100 + i, ppid: 10 + i, args: "codex" }));
  const read = createSharedProcessTableReader(async () => { queries++; return entries; }, () => now);
  const monitor = async (pid: number) => buildProcessSnapshotFromEntries(await read(), [pid]);
  const first = await Promise.all(Array.from({ length: 24 }, (_, i) => monitor(10 + i)));
  assert.equal(queries, 1, "24 simultaneous whole-system queries become one");
  assert.ok(first.every((s) => s.descendantProcesses.length === 1));
  now = 999;
  await monitor(10);
  assert.equal(queries, 1);
  now = 1000;
  entries = [{ pid: 999, ppid: 11, args: "python fresh.py" }];
  const next = await Promise.all([monitor(10), monitor(11)]);
  assert.equal(queries, 2);
  assert.deepEqual(next[0].descendantProcesses, []);
  assert.equal(next[1].foregroundTool, "python fresh.py");
});

test("shared query failures reject every waiter, discard expired data, and retry", async () => {
  let now = 0;
  let queries = 0;
  let fail = false;
  const read = createSharedProcessTableReader(async () => {
    queries++;
    if (fail) throw new Error("process listing failed");
    return [{ pid: 20, ppid: 10, args: "claude" }];
  }, () => now);
  await read();
  now = 1000;
  fail = true;
  const failed = await Promise.allSettled([read(), read(), read()]);
  assert.ok(failed.every((r) => r.status === "rejected"));
  assert.equal(queries, 2);
  await assert.rejects(read(), /process listing failed/);
  assert.equal(queries, 3, "failure is not cached");
  fail = false;
  assert.equal((await read())[0].pid, 20);
  assert.equal(queries, 4);
});

test("a slow process query does not extend the freshness window", async () => {
  let now = 0;
  let queries = 0;
  const read = createSharedProcessTableReader(async () => { queries++; now += 1500; return []; }, () => now);
  await read();
  await read();
  assert.equal(queries, 2);
});
