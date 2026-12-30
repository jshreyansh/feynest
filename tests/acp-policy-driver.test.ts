import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import {
  acpAllowKey,
  acpFullAccessAllows,
  canonicalizePath,
  evaluateAcpPermission,
  isPathWithinRoots,
  withFullAccessMode,
} from "../electron/manager-chat/acp-policy";
import { startAcpDriver } from "../electron/manager-chat/acp-driver";
import { startAntigravityDriver } from "../electron/manager-chat/antigravity-driver";
import { startOpenCodeDriver } from "../electron/manager-chat/drivers";
import { acpCapabilities } from "../shared/chat-stream-acp";
import type { ChatEvent } from "../shared/chat-events";

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async (n = 12) => {
  for (let i = 0; i < n; i++) await tick();
};

class FakeAcpChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: Array<Record<string, any>> = [];
  args: readonly string[] = [];
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        const msg = JSON.parse(line);
        this.written.push(msg);
        this.handler?.(msg);
      }
      done();
    },
  });
  constructor(private readonly handler?: (msg: Record<string, any>) => void) {
    super();
  }
  print(msg: object) {
    this.stdout.write(`${JSON.stringify(msg)}\n`);
  }
  kill() {
    this.emit("exit", null);
    return true;
  }
}

test("acp-policy: symlink-safe workspace containment allows edits inside roots and blocks symlink escapes", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-acp-policy-"));
  try {
    const workspace = path.join(tmp, "repo");
    const extraRoot = path.join(tmp, "shared-lib");
    const outside = path.join(tmp, "secrets");
    fs.mkdirSync(workspace, { recursive: true });
    fs.mkdirSync(extraRoot, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, "key.pem"), "secret");
    // Symlink inside workspace pointing outside workspace!
    const escapeLink = path.join(workspace, "escape-link");
    fs.symlinkSync(outside, escapeLink);

    const roots = [workspace, extraRoot];

    // New file inside workspace -> allowed.
    assert.equal(isPathWithinRoots(path.join(workspace, "src/new-file.ts"), roots, workspace), true);
    // Relative path inside workspace -> allowed.
    assert.equal(isPathWithinRoots("src/nested/file.ts", roots, workspace), true);
    // File inside secondary workdesk root -> allowed.
    assert.equal(isPathWithinRoots(path.join(extraRoot, "index.ts"), roots, workspace), true);
    // Direct path outside -> blocked.
    assert.equal(isPathWithinRoots(path.join(outside, "key.pem"), roots, workspace), false);
    // Traversal escaping workspace -> blocked.
    assert.equal(isPathWithinRoots(path.join(workspace, "../secrets/key.pem"), roots, workspace), false);
    // Symlink inside workspace pointing outside -> blocked!
    assert.equal(isPathWithinRoots(path.join(escapeLink, "key.pem"), roots, workspace), false);
    assert.equal(isPathWithinRoots(path.join(escapeLink, "brand-new.txt"), roots, workspace), false);
    assert.ok(canonicalizePath(path.join(escapeLink, "key.pem"))?.endsWith(path.join("secrets", "key.pem")));

    // evaluateAcpPermission under accept-edits:
    const allowInside = evaluateAcpPermission({
      mode: "accept-edits",
      toolCall: { name: "write_file", kind: "edit", locations: [{ path: path.join(workspace, "a.ts") }] },
      toolName: "Edit",
      input: { file_path: path.join(workspace, "a.ts") },
      alwaysAllowed: new Set(),
      workspaceRoots: roots,
      cwd: workspace,
    });
    assert.equal(allowInside.decision, "allow");
    assert.equal(allowInside.reason, "workspace-edit");

    const askEscape = evaluateAcpPermission({
      mode: "accept-edits",
      toolCall: { name: "write_file", kind: "edit", locations: [{ path: path.join(escapeLink, "key.pem") }] },
      toolName: "Edit",
      input: { file_path: path.join(escapeLink, "key.pem") },
      alwaysAllowed: new Set(),
      workspaceRoots: roots,
      cwd: workspace,
    });
    assert.equal(askEscape.decision, "ask");
    assert.equal(askEscape.reason, "outside-workspace");

    // Shell commands are NEVER auto-approved under accept-edits.
    const askShell = evaluateAcpPermission({
      mode: "accept-edits",
      toolCall: { name: "run_command", kind: "execute" },
      toolName: "Shell",
      input: { command: "rm -rf /tmp/foo" },
      alwaysAllowed: new Set(),
      workspaceRoots: roots,
      cwd: workspace,
    });
    assert.equal(askShell.decision, "ask");

    // A page script follows the chat's mode and Always allow like any tool: Feynest asks about
    // the script itself, at the tile's level (electron/browser-service.ts guardFor).
    const evalAsk = {
      toolCall: { name: "mcp__feynest__browser_eval", kind: "execute" },
      toolName: "mcp__feynest__browser_eval",
      input: { script: "document.title" },
      workspaceRoots: roots,
      cwd: workspace,
    };
    assert.equal(evaluateAcpPermission({ ...evalAsk, mode: "full-access", alwaysAllowed: new Set() }).reason, "full-access");
    assert.equal(evaluateAcpPermission({ ...evalAsk, mode: "default", alwaysAllowed: new Set(["mcp__feynest__browser_eval"]) }).reason, "session-always-allow");
    assert.equal(evaluateAcpPermission({ ...evalAsk, mode: "default", alwaysAllowed: new Set() }).decision, "ask");
    // With no window open nothing is approved for the person, page scripts included.
    assert.equal(evaluateAcpPermission({ ...evalAsk, mode: "full-access", alwaysAllowed: new Set(["mcp__feynest__browser_eval"]), windowOpen: false }).reason, "window-closed");
    // Questions to the person always prompt, even in full-access.
    const askUser = evaluateAcpPermission({ ...evalAsk, toolCall: { name: "mcp__feynest__ask_user" }, toolName: "mcp__feynest__ask_user", mode: "full-access", alwaysAllowed: new Set(["mcp__feynest__ask_user"]) });
    assert.equal(askUser.reason, "always-ask-tool");
    assert.equal(acpFullAccessAllows({ name: "feynest/browser_eval" }), true);
    assert.equal(acpAllowKey("Bash", { command: "npm test" }), "Bash:npm test");
    assert.deepEqual(
      withFullAccessMode([{ id: "build", label: "Build" }, { id: "plan", label: "Plan" }]).map((m) => m.id),
      ["build", "full-access", "plan"],
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acpCapabilities supports both ACP v2 grouped configOptions and ACP v1 modes/models", () => {
  const grouped = acpCapabilities([
    {
      id: "model",
      category: "model",
      currentValue: "claude-opus",
      options: [
        { group: "Anthropic", options: [{ value: "claude-opus", name: "Claude Opus" }] },
        { group: "Google", options: [{ value: "gemini-4", name: "Gemini 4" }] },
      ],
    },
    { id: "thought_level", category: "thought_level", currentValue: "high", options: [{ value: "low" }, { value: "high" }] },
  ]);
  assert.deepEqual(grouped.models.map((m) => m.id), ["claude-opus", "gemini-4"]);
  assert.equal(grouped.settings.model, "claude-opus");
  assert.equal(grouped.settings.effort, "high");

  const v1 = acpCapabilities(null, new Map(), {
    modes: {
      currentModeId: "code",
      availableModes: [
        { id: "code", name: "Code" },
        { id: "plan", name: "Plan" },
      ],
    },
    models: {
      currentModelId: "kimi-k2",
      availableModels: [
        { modelId: "kimi-k2", name: "Kimi K2" },
      ],
    },
  });
  assert.deepEqual(v1.modes.map((m) => m.id), ["code", "plan"]);
  assert.deepEqual(v1.models.map((m) => m.id), ["kimi-k2"]);
  assert.deepEqual(v1.settings, { model: "kimi-k2", effort: null, mode: "code" });
});

test("acp-driver: supports ACP v1 session/set_mode, session/set_model, and current_mode_update", async () => {
  const events: ChatEvent[] = [];
  const child = new FakeAcpChild((msg) => {
    if (msg.method === "initialize") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } });
    } else if (msg.method === "session/new") {
      child.print({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          sessionId: "v1-ses",
          modes: { currentModeId: "code", availableModes: [{ id: "code", name: "Code" }, { id: "plan", name: "Plan" }] },
          models: { currentModelId: "m1", availableModels: [{ modelId: "m1", name: "M1" }, { modelId: "m2", name: "M2" }] },
        },
      });
    } else if (msg.method === "session/set_mode" || msg.method === "session/set_model") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: {} });
    }
  });

  const d = startAcpDriver(
    {
      command: "kimi",
      bridgeArgs: [],
      cwd: "/tmp/v1",
      env: {},
      sessionId: null,
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      emit: (e) => events.push(e),
    },
    { name: "Kimi", logPrefix: "kimi", defaultExitPlanMode: "code" },
  );
  await settle();

  d.configure({ model: "m2", mode: "plan" });
  await settle();
  assert.deepEqual(
    child.written.filter((m) => m.method === "session/set_model").map((m) => m.params),
    [{ sessionId: "v1-ses", modelId: "m2" }],
  );
  assert.deepEqual(
    child.written.filter((m) => m.method === "session/set_mode").map((m) => m.params),
    [{ sessionId: "v1-ses", modeId: "plan" }],
  );
  assert.equal(events.filter((e): e is Extract<ChatEvent, { kind: "settings" }> => e.kind === "settings").at(-1)?.settings.mode, "plan");

  // Agent notifies mode changed back to code via ACP v1 current_mode_update.
  child.print({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "v1-ses", update: { sessionUpdate: "current_mode_update", currentModeId: "code" } } });
  await settle();
  assert.equal(events.filter((e): e is Extract<ChatEvent, { kind: "settings" }> => e.kind === "settings").at(-1)?.settings.mode, "code");
  d.stop();
});

test("antigravity-driver: passes native _meta.antigravity.systemPrompt.append and waits for async feynest MCP readiness", async () => {
  const events: ChatEvent[] = [];
  const child = new FakeAcpChild((msg) => {
    if (msg.method === "initialize") {
      child.print({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            _meta: { antigravity: { systemPrompt: { append: true }, asyncMcp: true } },
          },
        },
      });
    } else if (msg.method === "session/new") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-meta-1", configOptions: [] } });
      // Signal feynest MCP is still loading, then ready shortly after.
      child.print({ jsonrpc: "2.0", method: "antigravity-acp/mcp/feynest", params: { status: "loading" } });
    } else if (msg.method === "session/prompt") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }
  });

  const d = startAntigravityDriver(
    {
      command: "agy",
      bridgeArgs: [],
      cwd: "/tmp/agy-meta",
      memoryBrief: "Remember: workdesk handover facts",
      env: {},
      sessionId: null,
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      emit: (e) => events.push(e),
    },
    { mcpReadyTimeoutMs: 500 },
  );

  // Queue a prompt immediately; it should wait while feynest MCP is still loading.
  d.send("Check workspace");
  await settle();

  const newParams = child.written.find((m) => m.method === "session/new")?.params;
  assert.deepEqual(newParams, {
    cwd: "/tmp/agy-meta",
    mcpServers: [],
    _meta: { antigravity: { systemPrompt: { append: "Remember: workdesk handover facts" } } },
  });
  assert.equal(child.written.some((m) => m.method === "session/prompt"), false, "prompt waits for feynest MCP ready");

  // Once feynest MCP reports ready, the queued prompt dispatches immediately.
  child.print({ jsonrpc: "2.0", method: "antigravity-acp/mcp/feynest", params: { status: "ready" } });
  await settle();
  assert.equal(child.written.some((m) => m.method === "session/prompt"), true, "prompt dispatched once MCP is ready");
  d.stop();
});

test("opencode-driver: gains Full access, session Always allow, and page scripts without a second gate via shared ACP engine", async () => {
  const events: ChatEvent[] = [];
  const config = [
    { id: "mode", category: "mode", currentValue: "build", options: [{ value: "build", name: "Build" }, { value: "plan", name: "Plan" }] },
  ];
  const child = new FakeAcpChild((msg) => {
    if (msg.method === "initialize") child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
    if (msg.method === "session/new") child.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "oc-1", configOptions: config } });
    if (msg.method === "session/set_config_option") child.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: config } });
  });

  const d = startOpenCodeDriver({
    command: "opencode",
    bridgeArgs: [],
    cwd: "/tmp/oc-policy",
    env: {},
    sessionId: null,
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    emit: (e) => events.push(e),
  });
  await settle();

  const caps = events.find((e): e is Extract<ChatEvent, { kind: "capabilities" }> => e.kind === "capabilities")!;
  assert.deepEqual(caps.modes.map((m) => m.id), ["build", "full-access", "plan"]);

  // Session Always allow caches repeated command when agent only offers allow_once.
  child.print({
    jsonrpc: "2.0",
    id: 501,
    method: "session/request_permission",
    params: {
      sessionId: "oc-1",
      toolCall: { toolCallId: "t1", name: "shell", kind: "execute", rawInput: { command: "pnpm test" } },
      options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }],
    },
  });
  await settle();
  const ask1 = events.filter((e): e is Extract<ChatEvent, { kind: "approval_request" }> => e.kind === "approval_request").at(-1)!;
  d.answer(ask1.requestId, "allow_always");
  await settle();

  child.print({
    jsonrpc: "2.0",
    id: 502,
    method: "session/request_permission",
    params: {
      sessionId: "oc-1",
      toolCall: { toolCallId: "t2", name: "shell", kind: "execute", rawInput: { command: "pnpm test" } },
      options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }],
    },
  });
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 502 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "once" } });
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 1);

  // Full access auto-allows new shell commands, and page scripts (Feynest asks about those itself).
  d.configure({ mode: "full-access" });
  await settle();
  child.print({
    jsonrpc: "2.0",
    id: 503,
    method: "session/request_permission",
    params: {
      sessionId: "oc-1",
      toolCall: { toolCallId: "t3", name: "shell", kind: "execute", rawInput: { command: "git status" } },
      options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }],
    },
  });
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 503 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "once" } });

  child.print({
    jsonrpc: "2.0",
    id: 504,
    method: "session/request_permission",
    params: {
      sessionId: "oc-1",
      toolCall: { toolCallId: "t4", name: "mcp__feynest__browser_eval", kind: "execute", rawInput: { code: "1+1" } },
      options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }],
    },
  });
  await settle();
  assert.deepEqual(child.written.find((m) => m.id === 504 && !m.method)?.result, { outcome: { outcome: "selected", optionId: "once" } });
  assert.equal(events.filter((e) => e.kind === "approval_request").length, 1);
  d.stop();
});
