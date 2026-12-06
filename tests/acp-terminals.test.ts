import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { AcpTerminalError, AcpTerminals, commandLabel, keepTail, type AcpExitStatus } from "../electron/manager-chat/acp-terminals";
import { startOpenCodeDriver } from "../electron/manager-chat/drivers";
import { readOpenCodeShellEnds } from "../electron/manager-chat/opencode-shells";
import { acpBackgroundShell, acpShellEnded } from "../shared/chat-stream-acp";
import { patchJob, type ChatJob, type ChatJobPatch } from "../shared/chat-jobs";
import type { ChatEvent } from "../shared/chat-events";

const FIXTURES = path.join(import.meta.dirname, "fixtures", "chat-jobs");

/** A folder for a chat, resolved through links as the handler resolves it (macOS /var is /private/var). */
function chatFolder(): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "acp-terminals-")));
}

function terminals(root: string, sessionId = "ses_1", exits: Array<{ id: string; status: AcpExitStatus; by: string | null }> = []) {
  return new AcpTerminals({
    root,
    sessionId: () => sessionId,
    env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
    onExit: (id, status, by) => exits.push({ id, status, by }),
  });
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

test("keepTail keeps the last bytes, cut where a character starts", () => {
  assert.equal(keepTail("abcdef", 3), "def");
  assert.equal(keepTail("abc", 10), "abc");
  // "é" is two bytes: 3 bytes from "éé" can't start mid-character.
  assert.equal(keepTail("éé", 3), "é");
  assert.equal(keepTail("abc", 0), "");
});

test("a job's name is a shell's script itself, or the command with its arguments quoted", () => {
  assert.equal(commandLabel("/bin/sh", ["-c", "npm run dev"]), "npm run dev");
  assert.equal(commandLabel("bash", ["-lc", "sleep 30"]), "sleep 30");
  assert.equal(commandLabel("npm", ["run", "dev"]), "npm run dev");
  assert.equal(commandLabel("python3", ["-m", "http.server", "my dir"]), "python3 -m http.server 'my dir'");
});

test("a command runs in the chat's folder, or one inside it, and nowhere else", async () => {
  const root = chatFolder();
  fs.mkdirSync(path.join(root, "sub"));
  const outside = chatFolder();
  fs.symlinkSync(outside, path.join(root, "escape"));
  const t = terminals(root);
  const pwd = async (cwd?: string) => {
    const { terminalId } = await t.create({ sessionId: "ses_1", command: "/bin/pwd", ...(cwd ? { cwd } : {}) });
    await t.waitForExit({ sessionId: "ses_1", terminalId });
    return t.output({ sessionId: "ses_1", terminalId }).output.trim();
  };
  assert.equal(await pwd(), root);
  assert.equal(await pwd(path.join(root, "sub")), path.join(root, "sub"));
  for (const cwd of [outside, path.join(root, "escape"), path.join(root, ".."), "sub", path.join(root, "missing")]) {
    await assert.rejects(t.create({ sessionId: "ses_1", command: "/bin/pwd", cwd }), (e: unknown) => e instanceof AcpTerminalError && e.code === -32602, cwd);
  }
});

test("only the chat's own session may run commands, and only well-formed ones", async () => {
  const t = terminals(chatFolder());
  const refused = (params: unknown) => assert.rejects(t.create(params), (e: unknown) => e instanceof AcpTerminalError && e.code === -32602);
  await refused({ sessionId: "ses_other", command: "/bin/echo" });
  await refused({ command: "/bin/echo" });
  await refused({ sessionId: "ses_1", command: "" });
  await refused({ sessionId: "ses_1", command: "/bin/echo", args: "hi" });
  await refused({ sessionId: "ses_1", command: "/bin/echo", args: [1] });
  await refused({ sessionId: "ses_1", command: "/bin/echo", env: [{ name: "BAD NAME", value: "x" }] });
  await refused({ sessionId: "ses_1", command: "/bin/echo", outputByteLimit: -1 });
  // Another session's request about a real terminal is refused too.
  const { terminalId } = await t.create({ sessionId: "ses_1", command: "/bin/echo", args: ["x"] });
  assert.throws(() => t.output({ sessionId: "ses_other", terminalId }), AcpTerminalError);
  assert.throws(() => t.output({ sessionId: "ses_1", terminalId: "term-not-ours" }), AcpTerminalError);
});

test("arguments are passed as they are, never read by a shell", async () => {
  const t = terminals(chatFolder());
  const { terminalId } = await t.create({ sessionId: "ses_1", command: "/bin/echo", args: ["$(echo hacked); echo `id`", "&& rm -rf ~"] });
  await t.waitForExit({ sessionId: "ses_1", terminalId });
  assert.equal(t.output({ sessionId: "ses_1", terminalId }).output, "$(echo hacked); echo `id` && rm -rf ~\n");
});

test("a command's own variables go over the agent's environment", async () => {
  const t = terminals(chatFolder());
  const { terminalId } = await t.create({ sessionId: "ses_1", command: "/bin/sh", args: ["-c", 'printf "%s" "$GREETING"'], env: [{ name: "GREETING", value: "hi there" }] });
  await t.waitForExit({ sessionId: "ses_1", terminalId });
  assert.equal(t.output({ sessionId: "ses_1", terminalId }).output, "hi there");
});

test("output is kept within the agent's byte limit, from the end, whole characters only", async () => {
  const t = terminals(chatFolder());
  const { terminalId } = await t.create({
    sessionId: "ses_1",
    command: process.execPath,
    args: ["-e", "process.stdout.write('é'.repeat(5000) + 'END')"],
    outputByteLimit: 102,
  });
  await t.waitForExit({ sessionId: "ses_1", terminalId });
  const out = t.output({ sessionId: "ses_1", terminalId });
  assert.equal(out.truncated, true);
  assert.ok(Buffer.byteLength(out.output) <= 102);
  assert.ok(out.output.endsWith("éEND"));
  assert.ok(!out.output.includes("�"));
  assert.equal(t.tail(terminalId, 4), "END");
});

test("how a command ended is told to whoever waits and in its output", async () => {
  const exits: Array<{ id: string; status: AcpExitStatus; by: string | null }> = [];
  const t = terminals(chatFolder(), "ses_1", exits);
  const { terminalId } = await t.create({ sessionId: "ses_1", command: "/bin/sh", args: ["-c", "echo out; echo err >&2; exit 3"] });
  assert.deepEqual(await t.waitForExit({ sessionId: "ses_1", terminalId }), { exitCode: 3, signal: null });
  const out = t.output({ sessionId: "ses_1", terminalId });
  assert.deepEqual(out.exitStatus, { exitCode: 3, signal: null });
  assert.match(out.output, /out\n/);
  assert.match(out.output, /err\n/);
  assert.deepEqual(exits, [{ id: terminalId, status: { exitCode: 3, signal: null }, by: null }]);
});

test("kill ends the command and what it started; the terminal stays for its output", async () => {
  const exits: Array<{ id: string; status: AcpExitStatus; by: string | null }> = [];
  const t = terminals(chatFolder(), "ses_1", exits);
  const { terminalId } = await t.create({ sessionId: "ses_1", command: "/bin/sh", args: ["-c", "sleep 30 & echo $!; wait"] });
  await until(() => /\d+\n/.test(t.output({ sessionId: "ses_1", terminalId }).output));
  const grandchild = Number(t.output({ sessionId: "ses_1", terminalId }).output.trim());
  assert.ok(alive(grandchild));
  assert.deepEqual(t.kill({ sessionId: "ses_1", terminalId }), {});
  const status = await t.waitForExit({ sessionId: "ses_1", terminalId });
  assert.equal(status.signal, "SIGTERM");
  await until(() => !alive(grandchild));
  assert.equal(exits[0].by, "agent");
  assert.ok(t.output({ sessionId: "ses_1", terminalId }).exitStatus);
});

test("release ends a running command and forgets it; Feynest's stop and quitting end the rest", async () => {
  const exits: Array<{ id: string; status: AcpExitStatus; by: string | null }> = [];
  const t = terminals(chatFolder(), "ses_1", exits);
  const sleeper = () => t.create({ sessionId: "ses_1", command: "/bin/sleep", args: ["30"] });
  const a = await sleeper();
  const b = await sleeper();
  const c = await sleeper();
  assert.deepEqual(t.release({ sessionId: "ses_1", terminalId: a.terminalId }), {});
  assert.throws(() => t.output({ sessionId: "ses_1", terminalId: a.terminalId }), AcpTerminalError);
  assert.equal(t.stop(b.terminalId), true);
  t.releaseAll();
  await until(() => exits.length === 3);
  assert.deepEqual(
    Object.fromEntries(exits.map((e) => [e.id, e.by])),
    { [a.terminalId]: "agent", [b.terminalId]: "feynest", [c.terminalId]: "feynest" },
  );
  await assert.rejects(sleeper(), AcpTerminalError);
});

test("a command that can't start is refused, not left hanging", async () => {
  const t = terminals(chatFolder());
  await assert.rejects(t.create({ sessionId: "ses_1", command: "/no/such/command" }), (e: unknown) => e instanceof AcpTerminalError && /Couldn't start/.test(e.message));
});

// ---- OpenCode's own background shells (what opencode 2.1.4 really does) ----

test("OpenCode's background shell answer names the shell, and its output file only in OpenCode's shell folder", () => {
  const text = "Command moved to the background (shell ID: sh_228c5eb89001fuUmRsSXbbja8K).\nOutput is streaming to: /Users/me/.local/share/opencode/shell/b4d5/sh_228c5eb89001fuUmRsSXbbja8K.out";
  assert.deepEqual(acpBackgroundShell(text), { id: "sh_228c5eb89001fuUmRsSXbbja8K", outputFile: "/Users/me/.local/share/opencode/shell/b4d5/sh_228c5eb89001fuUmRsSXbbja8K.out" });
  assert.deepEqual(acpBackgroundShell(text.replace(/Output is streaming to: .*/, "Output is streaming to: /etc/passwd")), { id: "sh_228c5eb89001fuUmRsSXbbja8K" });
  assert.equal(acpBackgroundShell("slept\n"), null);
});

test("OpenCode's record of a shell's end becomes the job's end", () => {
  const recorded = fs.readFileSync(path.join(FIXTURES, "acp-opencode-shell-end.json"), "utf8");
  assert.deepEqual(acpShellEnded(recorded), { id: "sh_228c5eb89001fuUmRsSXbbja8K", state: "done", exitCode: 0, summary: "done-x" });
  const row = JSON.parse(recorded);
  assert.equal(acpShellEnded({ ...row, metadata: { ...row.metadata, exit: 1 } })?.state, "failed");
  assert.equal(acpShellEnded({ ...row, metadata: { ...row.metadata, state: "cancelled", exit: null } })?.state, "stopped");
  assert.equal(acpShellEnded({ ...row, metadata: { ...row.metadata, state: "running" } }), null);
  assert.equal(acpShellEnded({ metadata: { source: "subagent" } }), null);
  assert.equal(acpShellEnded("not json"), null);
});

test("shell ends are read from OpenCode's database by shell id, across sessions, from the time asked", () => {
  const require = createRequire(import.meta.url);
  const { DatabaseSync } = require("node:sqlite") as { DatabaseSync: new (file: string) => { exec(sql: string): void; prepare(sql: string): { run(...a: unknown[]): void }; close(): void } };
  const dbPath = path.join(chatFolder(), "opencode.db");
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)");
  const recorded = fs.readFileSync(path.join(FIXTURES, "acp-opencode-shell-end.json"), "utf8").trim();
  const insert = db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)");
  insert.run("m1", "ses_child", "synthetic", 1, 2000, 2000, recorded);
  insert.run("m2", "ses_x", "synthetic", 2, 2000, 2000, recorded.replaceAll("sh_228c5eb89001fuUmRsSXbbja8K", "sh_other"));
  insert.run("m3", "ses_x", "synthetic", 3, 500, 500, recorded.replaceAll("sh_228c5eb89001fuUmRsSXbbja8K", "sh_old"));
  db.close();
  assert.deepEqual(readOpenCodeShellEnds(["sh_228c5eb89001fuUmRsSXbbja8K", "sh_old", "sh_running"], 1000, dbPath), [
    { id: "sh_228c5eb89001fuUmRsSXbbja8K", state: "done", exitCode: 0, summary: "done-x" },
  ]);
  assert.deepEqual(readOpenCodeShellEnds(["sh_x"], 0, path.join(os.tmpdir(), "no-such-opencode.db")), []);
});

// ---- The driver ----

/** A stand-in `opencode acp` process: what Feynest writes is kept, what it prints is ours to feed. */
class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: Array<Record<string, any>> = [];
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) this.onWrite(JSON.parse(line));
      done();
    },
  });
  onWrite(msg: Record<string, any>) {
    this.written.push(msg);
    if (msg.method === "initialize") this.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
    if (msg.method === "session/new") this.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: this.sessionId } });
  }
  constructor(readonly sessionId: string) {
    super();
  }
  kill() {
    this.emit("exit", null);
    return true;
  }
  print(msg: object) {
    this.stdout.write(`${JSON.stringify(msg)}\n`);
  }
  /** Our answer to one of its requests, once it comes. */
  async answerTo(id: string | number): Promise<Record<string, any>> {
    await until(() => this.written.some((m) => m.id === id && !m.method));
    return this.written.find((m) => m.id === id && !m.method)!;
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async (n = 10) => {
  for (let i = 0; i < n; i++) await tick();
};

function driver(sessionId: string, deps: Parameters<typeof startOpenCodeDriver>[1] = {}, cwd = chatFolder()) {
  const child = new FakeChild(sessionId);
  const events: ChatEvent[] = [];
  const d = startOpenCodeDriver(
    {
      command: "opencode",
      bridgeArgs: [],
      cwd,
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      sessionId: null,
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      emit: (e) => events.push(e),
    },
    deps,
  );
  const jobs = () => events.filter((e): e is Extract<ChatEvent, { kind: "job" }> => e.kind === "job");
  const fold = () => jobs().reduce<ChatJob[]>((all, e) => patchJob(all, e.job, e.at), []);
  return { child, events, d, jobs, fold, cwd };
}

/** The agent's side of a recorded run: what it printed, in order. */
function recorded(file: string, replace: Record<string, string> = {}): Array<Record<string, any>> {
  return fs
    .readFileSync(path.join(FIXTURES, file), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(Object.entries(replace).reduce((s, [k, v]) => s.replaceAll(k, v), l)))
    .filter((r) => r.dir === "in")
    .map((r) => r.msg);
}

test("the driver offers to run OpenCode's commands; a command OpenCode runs itself and waits for is no job (recorded, opencode 2.1.4)", async () => {
  const { child, d, jobs } = driver("ses_dd73ffd1dffeCdN3fkZNlNz4DJ");
  await settle();
  assert.equal(child.written.find((m) => m.method === "initialize")?.params.clientCapabilities.terminal, true);
  d.send("run it");
  await settle();
  const promptId = child.written.find((m) => m.method === "session/prompt")!.id;
  for (const msg of recorded("acp-opencode-foreground.jsonl").filter((m) => m.method)) child.print(msg);
  child.print({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
  await settle();
  assert.deepEqual(jobs(), []);
  d.stop();
});

test("OpenCode's own background shell is a job from its tool call until its record says it ended (recorded, opencode 2.1.4)", async () => {
  const asked: Array<{ ids: readonly string[]; since: number }> = [];
  let ended: ChatJobPatch[] = [];
  const { child, d, fold } = driver("ses_dd73a1f62ffeQ49Q8XYCLipAYh", {
    shellEnds: (ids, since) => {
      asked.push({ ids, since });
      return ended;
    },
    shellCheckMs: 20,
  });
  await settle();
  d.send("start it");
  await settle();
  const promptId = child.written.find((m) => m.method === "session/prompt")!.id;
  const firstTurn = recorded("acp-opencode-background-shell.jsonl").filter((m) => m.method === "session/update" && !m.params.update.messageId?.startsWith("msg_228c669"));
  for (const msg of firstTurn) child.print(msg);
  child.print({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
  await settle();
  const [job] = fold();
  assert.deepEqual(
    { ...job, startedAt: undefined },
    {
      id: "sh_228c5eb89001fuUmRsSXbbja8K",
      kind: "shell",
      name: "sleep 5; echo done-x",
      state: "running",
      canStop: false,
      toolCallId: "chatcmpl-tool-9a388b7deb8f6e28",
      outputFile: "/Users/me/.local/share/opencode/shell/b4d5208aaecb062a24ffc66072ea890cc486541b/sh_228c5eb89001fuUmRsSXbbja8K.out",
      startedAt: undefined,
    },
  );
  assert.ok(job.startedAt);
  // Not stoppable from outside OpenCode, and its output is the file it named, not the driver's.
  assert.equal(d.jobOutput?.(job.id), null);

  await until(() => asked.length > 0);
  assert.deepEqual(asked[0].ids, ["sh_228c5eb89001fuUmRsSXbbja8K"]);
  ended = [acpShellEnded(fs.readFileSync(path.join(FIXTURES, "acp-opencode-shell-end.json"), "utf8"))!];
  await until(() => fold()[0].state !== "running");
  assert.deepEqual({ state: fold()[0].state, exitCode: fold()[0].exitCode, summary: fold()[0].summary }, { state: "done", exitCode: 0, summary: "done-x" });
  // Nothing runs, so OpenCode's record isn't read any more.
  const reads = asked.length;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(asked.length, reads);
  d.stop();
});

test("a command the agent asks Feynest to run is a live, stoppable job tied to its tool call (ACP terminal/*, per the spec)", async () => {
  const { child, d, fold, cwd } = driver("ses_new1");
  await settle();
  const lines = recorded("acp-terminal-protocol.jsonl", { $CWD: cwd });
  child.print(lines[0]);
  child.print(lines[1]);
  const created = await child.answerTo("t1");
  const terminalId = created.result.terminalId as string;
  assert.match(terminalId, /^term-/);
  const fill = (m: Record<string, any>) => JSON.parse(JSON.stringify(m).replaceAll("$TERMINAL", terminalId));
  for (const m of lines.slice(2, 4)) child.print(fill(m));
  assert.deepEqual((await child.answerTo("t2")).result, { exitCode: 2, signal: null });
  child.print(fill(lines[4]));
  assert.deepEqual((await child.answerTo("t3")).result, { output: "built\n", truncated: false, exitStatus: { exitCode: 2, signal: null } });
  child.print(fill(lines[5]));
  await settle();
  const job = fold().find((j) => j.id === terminalId)!;
  assert.deepEqual(
    { name: job.name, kind: job.kind, live: job.live, canStop: job.canStop, toolCallId: job.toolCallId, state: job.state, exitCode: job.exitCode },
    { name: "printf 'built\\n'; exit 2", kind: "shell", live: true, canStop: true, toolCallId: "call_build", state: "failed", exitCode: 2 },
  );
  assert.equal(d.jobOutput?.(terminalId), "built\n");
  child.print(fill(lines[6]));
  assert.deepEqual((await child.answerTo("t4")).result, {});
  assert.equal(d.jobOutput?.(terminalId), null);
  d.stop();
});

test("Stop on a job ends Feynest's command and the agent hears how it ended; the agent leaving ends the rest", async () => {
  const { child, d, fold, cwd } = driver("ses_new1");
  await settle();
  const create = (id: string) => child.print({ jsonrpc: "2.0", id, method: "terminal/create", params: { sessionId: "ses_new1", command: "/bin/sleep", args: ["30"], cwd } });
  create("a");
  create("b");
  const a = (await child.answerTo("a")).result.terminalId as string;
  const b = (await child.answerTo("b")).result.terminalId as string;
  child.print({ jsonrpc: "2.0", id: "wa", method: "terminal/wait_for_exit", params: { sessionId: "ses_new1", terminalId: a } });
  await settle();
  d.stopJob?.(a);
  assert.deepEqual((await child.answerTo("wa")).result, { exitCode: null, signal: "SIGTERM" });
  await until(() => fold().find((j) => j.id === a)?.state !== "running");
  assert.equal(fold().find((j) => j.id === a)?.state, "stopped");
  assert.equal(fold().find((j) => j.id === a)?.cutOff, undefined);
  d.stop();
  await until(() => fold().find((j) => j.id === b)?.state !== "running");
  assert.deepEqual({ state: fold().find((j) => j.id === b)?.state, cutOff: fold().find((j) => j.id === b)?.cutOff }, { state: "stopped", cutOff: true });
});

test("a terminal request for another session or outside the folder is refused and starts nothing", async () => {
  const { child, d, jobs } = driver("ses_new1");
  await settle();
  child.print({ jsonrpc: "2.0", id: "x1", method: "terminal/create", params: { sessionId: "ses_other", command: "/bin/echo" } });
  child.print({ jsonrpc: "2.0", id: "x2", method: "terminal/create", params: { sessionId: "ses_new1", command: "/bin/echo", cwd: os.homedir() } });
  child.print({ jsonrpc: "2.0", id: "x3", method: "fs/read_text_file", params: { sessionId: "ses_new1", path: "/etc/hosts" } });
  assert.equal((await child.answerTo("x1")).error.code, -32602);
  assert.equal((await child.answerTo("x2")).error.code, -32602);
  assert.equal((await child.answerTo("x3")).error.code, -32601);
  assert.deepEqual(jobs(), []);
  d.stop();
});
