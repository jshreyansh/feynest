import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { buildClaudeCloudPtyLaunch, checkClaudeCloudRepoReady, parseClaudeCloudOutput, sendClaudeCloudFollowUp, teleportClaudeCloudSession, type ClaudeCloudRunner } from "../electron/cloud-sessions/claude-cloud-service";
import { buildAgyCloudPtyLaunch, parseAgyCloudOutput } from "../electron/cloud-sessions/agy-cloud-launch";

const url = "https://claude.ai/code/session_123?from=cli&m=0";
function tmp(t: any) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-cloud-test-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; }

test("Claude managed cloud PTY uses only cloud and prompt with opt-in bundle env and optional model/effort", () => {
  assert.deepEqual(buildClaudeCloudPtyLaunch({ prompt: "fix it" }), { args: ["--cloud", "fix it"], env: {} });
  assert.deepEqual(buildClaudeCloudPtyLaunch({ prompt: "fix it", model: "opus", effort: "high" }), {
    args: ["--model", "opus", "--effort", "high", "--cloud", "fix it"], env: {},
  });
  assert.deepEqual(buildClaudeCloudPtyLaunch({ prompt: "fix it", model: "default" }), { args: ["--cloud", "fix it"], env: {} });
  assert.throws(() => buildClaudeCloudPtyLaunch({}), /task description/i);
  assert.throws(() => buildClaudeCloudPtyLaunch({ prompt: "   " }), /task description/i);
  assert.deepEqual(buildClaudeCloudPtyLaunch({ prompt: "fix it", useLocalBundle: true }).env, { CCR_FORCE_BUNDLE: "1" });
  assert.ok(!JSON.stringify(buildClaudeCloudPtyLaunch({ prompt: "fix" })).includes("127.0.0.1"));
});

test("Claude repo preflight blocks empty git folders before opening a dead terminal", async (t) => {
  const dir = tmp(t);
  assert.equal((await checkClaudeCloudRepoReady(dir)).ok, false);
  execFileSync("git", ["init", "-q", dir]);
  const noCommit = await checkClaudeCloudRepoReady(dir);
  assert.equal(noCommit.ok, false);
  assert.match(noCommit.error, /no git commits/i);
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "add", "README.md"], { cwd: dir });
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "init"], { cwd: dir });
  assert.deepEqual(await checkClaudeCloudRepoReady(dir), { ok: true });
});

test("Claude only passes environment for explicit self-hosted ccpool", () => {
  assert.deepEqual(buildClaudeCloudPtyLaunch({ selfHostedPool: "ccpool_abc", prompt: "fix" }).args, ["--environment", "ccpool_abc", "fix"]);
  assert.throws(() => buildClaudeCloudPtyLaunch({ selfHostedPool: "managed-123" }), /Invalid/);
});

test("Claude PTY output extracts session URL and teleport command through ANSI decoration", () => {
  assert.deepEqual(parseClaudeCloudOutput(`\x1b[32mCreated cloud session\x1b[0m\nView ${url}\nResume with claude --teleport session_123`), {
    sessionId: "session_123", url, teleportCommand: "claude --teleport session_123",
  });
  assert.equal(parseClaudeCloudOutput("claude --teleport session_abc").sessionId, "session_abc");
});

test("consent and folder trust text produce no automated answer or fabricated session", () => {
  assert.deepEqual(parseClaudeCloudOutput("Do you trust this folder?\nUpload local files? [y/N]"), {});
});

test("auth expiry hint is exposed for the terminal UI", () => {
  assert.equal(parseClaudeCloudOutput("Authentication expired. Please sign in again.").authExpired, true);
  assert.equal(parseClaudeCloudOutput("Session created").authExpired, undefined);
});

for (const value of ["https://claude.ai.evil.test/code/session_123", "http://claude.ai/code/session_123", "https://user@claude.ai/code/session_123", "https://claude.ai:444/code/session_123", "https://chatgpt.com/code/session_123", "file:///tmp/session_123"]) {
  test(`unsafe Claude output URL rejected: ${value}`, () => { assert.equal(parseClaudeCloudOutput(`View ${value}`).url, undefined); });
}

test("ok true follow-up means queued, using the empirically verified argv", async () => {
  let observed: readonly string[] = [];
  const runner: ClaudeCloudRunner = async (command, args) => { assert.equal(command, "claude"); observed = args; return { stdout: JSON.stringify({ ok: true, session_id: "session_123", url }), stderr: "" }; };
  assert.deepEqual(await sendClaudeCloudFollowUp({ sessionId: "session_123", cwd: "/repo", text: "next", runner }), { ok: true, status: "queued", sessionId: "session_123", url });
  assert.deepEqual(observed, ["-p", "next", "--cloud", "session_123", "--output-format", "json"]);
});

test("follow-up provider errors and malformed output remain errors", async () => {
  const opts = { sessionId: "session_123", cwd: "/repo", text: "next" };
  assert.deepEqual(await sendClaudeCloudFollowUp({ ...opts, runner: async () => ({ stdout: '{"ok":false,"error":"expired"}', stderr: "" }) }), { ok: false, error: "expired" });
  assert.equal((await sendClaudeCloudFollowUp({ ...opts, runner: async () => ({ stdout: "no json", stderr: "" }) })).ok, false);
});

test("follow-up rejects unsafe returned URLs and mismatched session IDs", async () => {
  for (const result of [{ ok: true, url: "https://evil.test" }, { ok: true, session_id: "session_other" }]) {
    const response = await sendClaudeCloudFollowUp({ sessionId: "session_123", cwd: "/repo", text: "next", runner: async () => ({ stdout: JSON.stringify(result), stderr: "" }) });
    assert.equal(response.ok, false);
  }
});

test("invalid session or empty follow-up refuses before spawning", async () => {
  let calls = 0; const runner: ClaudeCloudRunner = async () => { calls++; throw new Error("must not run"); };
  for (const opts of [{ sessionId: "--bad", text: "hi" }, { sessionId: "session_123", text: " " }]) assert.equal((await sendClaudeCloudFollowUp({ ...opts, cwd: "/repo", runner })).ok, false);
  assert.equal(calls, 0);
});

test("teleport refuses dirty git before invoking Claude and leaves status unchanged", async (t) => {
  const dir = tmp(t);
  execFileSync("git", ["init", "-q", dir]); fs.writeFileSync(path.join(dir, "untracked.txt"), "private");
  const before = execFileSync("git", ["status", "--porcelain"], { cwd: dir }).toString();
  let claudeCalls = 0;
  const runner: ClaudeCloudRunner = async (command, args) => {
    if (command !== "git") { claudeCalls++; throw new Error("must not run"); }
    return { stdout: execFileSync(command, [...args], { cwd: dir, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } }).toString(), stderr: "" };
  };
  const result = await teleportClaudeCloudSession({ cwd: dir, sessionId: "session_123", runner });
  assert.equal(result.ok, false); assert.match(result.error ?? "", /clean git/); assert.match(result.warning ?? "", /quota/); assert.equal(claudeCalls, 0);
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: dir }).toString(), before);
});

test("teleport verifies repository and clean checkout then performs one explicit paid turn", async (t) => {
  const dir = tmp(t); const calls: Array<[string, readonly string[]]> = [];
  const runner: ClaudeCloudRunner = async (command, args) => { calls.push([command, args]); return { stdout: command === "git" ? "" : '{"type":"result","is_error":false,"result":"Restored"}', stderr: "" }; };
  const result = await teleportClaudeCloudSession({ cwd: dir, sessionId: "session_123", runner });
  assert.equal(result.ok, true); assert.match(result.warning ?? "", /plan quota/);
  assert.deepEqual(calls.map(([command]) => command), ["git", "git", "claude"]);
  assert.deepEqual(calls[2][1], ["--teleport", "session_123", "-p", "Summarize the current state and files changed so we can continue locally.", "--output-format", "json"]);
});

test("missing repo and non-repository preflight never invoke teleport", async (t) => {
  const dir = tmp(t); let calls = 0;
  const runner: ClaudeCloudRunner = async () => { calls++; throw new Error("not a git repository"); };
  assert.equal((await teleportClaudeCloudSession({ cwd: path.join(dir, "missing"), sessionId: "session_123", runner })).ok, false); assert.equal(calls, 0);
  assert.equal((await teleportClaudeCloudSession({ cwd: dir, sessionId: "session_123", runner })).ok, false); assert.equal(calls, 1);
});

test("actual main PTY launch path bypasses bridge setup and guards repeated cloud creates", async (t) => {
  const ts = await import("typescript"); const vm = await import("node:vm");
  const dir = tmp(t);
  const { CloudRegistry } = await import("../electron/cloud-sessions/cloud-registry");
  const { buildAgyCloudPtyLaunch } = await import("../electron/cloud-sessions/agy-cloud-launch");
  const source = fs.readFileSync(new URL("../electron/main.ts", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("async function prepareTerminalLaunch("), source.indexOf("/** A worker that outlived the app"));
  for (const provider of ["claude", "antigravity"] as const) {
    const store = new CloudRegistry(path.join(dir, `${provider}.json`));
    store.register("t1", { provider, cwd: dir, prompt: "do work", projectRef: "project-1" });
    const context: any = {
      fs, cloudRegistry: store, getCliDir: () => "/cli", getLoginShellEnv: async () => ({ PATH: "/bin", FEYNEST_SOCKET: "127.0.0.1:1234" }),
      harnessProfileStore: {}, accountRegistry: { resolveLaunchAccount: () => ({ isSystemDefault: true }), antigravityLaunchEnv: () => ({ AGY_AUTH: "local-sign-in" }) },
      buildClaudeCloudPtyLaunch, buildAgyCloudPtyLaunch, chatAgentCommand: (type: string) => type === "antigravity" ? "agy" : "claude",
      getTerminalExtraPathEntries: () => ["/cli"], prepareBridgeLaunch: () => { throw new Error("Local bridge must not be called"); },
    };
    vm.runInNewContext(ts.transpile(block, { target: ts.ScriptTarget.ES2022 }), context);
    const result = await context.prepareTerminalLaunch({ terminalId: "t1", terminalType: provider, cwd: dir, shell: "untrusted-override", args: ["--mcp-config", "127.0.0.1"] });
    assert.equal(result.shell, provider === "claude" ? "claude" : "agy");
    assert.deepEqual(Array.from(result.args), provider === "claude" ? ["--cloud", "do work"] : ["--remote-agent", "--project", "project-1", "--prompt-interactive", "do work"]);
    assert.equal(result.envOverrides.FEYNEST_SOCKET, undefined);
    await assert.rejects(context.prepareTerminalLaunch({ terminalId: "t1", terminalType: provider, cwd: dir }), /already attempted/);
  }
});

test("actual PTY observer waits for a complete session line and parses both Claude and Antigravity live states", async (t) => {
  const ts = await import("typescript"); const vm = await import("node:vm"); const dir = tmp(t);
  const { CloudRegistry } = await import("../electron/cloud-sessions/cloud-registry"); const store = new CloudRegistry(path.join(dir, "registry.json"));
  store.register("t1", { provider: "claude", cwd: dir });
  store.register("t2", { provider: "antigravity", cwd: dir });
  const source = fs.readFileSync(new URL("../electron/main.ts", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("const cloudPtyBuffers ="), source.indexOf("const chatEngine = new ChatEngine("));
  const context: any = { cloudRegistry: store, parseClaudeCloudOutput, parseAgyCloudOutput };
  vm.runInNewContext(ts.transpile(block, { target: ts.ScriptTarget.ES2022 }), context);
  context.observeCloudPtyOutput("t1", "Upload this repository to Anthropic?");
  assert.equal(store.get("t1")!.observation.remoteState, "waiting_human");
  context.observeCloudPtyOutput("t1", "View https://claude.ai/code/session_");
  let e = store.get("t1")!; assert.equal(e.location.kind === "vendor_cloud" && e.location.cloudSessionId, undefined);
  context.observeCloudPtyOutput("t1", "complete?from=cli\n");
  e = store.get("t1")!; assert.equal(e.location.kind === "vendor_cloud" && e.location.cloudSessionId, "session_complete");
  assert.equal(e.observation.remoteState, "unknown");
  context.cloudPtyExited("t1"); e = store.get("t1")!;
  assert.equal(e.observation.attachment, "detached"); assert.equal(e.observation.remoteState, "unknown");

  // Antigravity Cloud transitions out of starting cleanly on trust prompt -> booted -> generating -> idle.
  assert.equal(store.get("t2")!.observation.remoteState, "starting");
  context.observeCloudPtyOutput("t2", "Do you trust the contents of this project?");
  assert.equal(store.get("t2")!.observation.remoteState, "waiting_human");
  context.observeCloudPtyOutput("t2", "Antigravity CLI 1.6.4\nremote workspace");
  assert.equal(store.get("t2")!.observation.remoteState, "idle");
  context.observeCloudPtyOutput("t2", "Generating... remote · CLI Project (MacBook-Air-9.local)");
  assert.equal(store.get("t2")!.observation.remoteState, "working");
  context.observeCloudPtyOutput("t2", "Hey! How can I help you today?\n> \n? for shortcuts");
  assert.equal(store.get("t2")!.observation.remoteState, "idle");
  // Fast turn where both markers arrive in one chunk settles on the later state.
  context.observeCloudPtyOutput("t2", "esc to cancel\nDone!\n? for shortcuts");
  assert.equal(store.get("t2")!.observation.remoteState, "idle");
});

test("Antigravity Cloud launch forwards optional model, effort, and mode flags", () => {
  assert.deepEqual(
    buildAgyCloudPtyLaunch({ projectRef: "proj-1", model: "Gemini Neon (High)", effort: "high", mode: "plan", prompt: "hi" }).args,
    ["--remote-agent", "--project", "proj-1", "--model", "Gemini Neon (High)", "--effort", "high", "--mode", "plan", "--prompt-interactive", "hi"],
  );
});
