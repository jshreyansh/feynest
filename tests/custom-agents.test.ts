import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildCustomTerminalArgs,
  builtinOverlapForRegistryId,
  customAgentSupportsChat,
  customAgentSupportsTerminal,
  customAgentSwitchable,
  formatArgString,
  nodePlatformToAcpTarget,
  parseAcpRegistryPayload,
  selectAcpDistribution,
  splitArgString,
  type AcpRegistryAgent,
} from "../shared/custom-agents";
import {
  AcpRegistryClient,
  CustomAgentStore,
  installAcpBinary,
  isSafeArchiveEntry,
  type FetchLike,
} from "../electron/custom-agents";
import { ChatEngine } from "../electron/manager-chat/chat-engine";
import type { ChatEvent } from "../shared/chat-events";
import { readWorkspaceSnapshot } from "../src/snapshotBridge";
import { buildWorkdeskSections } from "../src/workdesk/workdeskModel";

function makeTempDir(prefix = "feynest-custom-agents-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeTarGzBuffer(
  files: Record<string, { content: string; mode?: number } | { symlink: string }>,
): Buffer {
  const dir = makeTempDir("feynest-tar-src-");
  const out = path.join(os.tmpdir(), `feynest-tar-${Date.now()}-${Math.random().toString(16).slice(2)}.tar.gz`);
  try {
    for (const [rel, spec] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      if ("symlink" in spec) {
        fs.symlinkSync(spec.symlink, full);
      } else {
        fs.writeFileSync(full, spec.content, { mode: spec.mode ?? 0o644 });
      }
    }
    execFileSync("tar", ["-czf", out, "-C", dir, ...Object.keys(files)]);
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(out, { force: true });
  }
}

function mockResponse(body: Buffer | string, status = 200, url = "https://cdn.agentclientprotocol.com/test"): Response {
  const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    url,
    headers: new Headers({ "content-length": String(bytes.byteLength) }),
    json: async () => JSON.parse(bytes.toString("utf8")),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    body: null,
  } as unknown as Response;
}

const SAMPLE_REGISTRY_PAYLOAD = {
  version: "1.0.0",
  agents: [
    {
      id: "amp-acp",
      name: "Amp",
      version: "0.13.0",
      description: "ACP wrapper for Amp",
      repository: "https://github.com/tao12345666333/amp-acp",
      icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/amp-acp.svg",
      distribution: {
        binary: {
          "darwin-aarch64": {
            archive: "https://github.com/example/amp-acp/releases/download/v0.13.0/amp-acp-darwin-aarch64.tar.gz",
            cmd: "./amp-acp",
            sha256: "ca3315e3e54ea85c7e5db09d19a1908cd2ea149c8e83a728cefb814c7a490edf",
          },
          "linux-x86_64-musl": {
            archive: "https://github.com/example/amp-acp/releases/download/v0.13.0/amp-acp-linux-x86_64-musl.tar.gz",
            cmd: "./amp-acp",
          },
        },
      },
    },
    {
      id: "auggie",
      name: "Auggie CLI",
      version: "0.37.0",
      description: "Augment Code software agent",
      distribution: {
        npx: {
          package: "@augmentcode/auggie@0.37.0",
          args: ["--acp"],
          env: { AUGMENT_DISABLE_AUTO_UPDATE: "1" },
        },
      },
    },
    {
      id: "fast-agent",
      name: "fast-agent",
      version: "0.10.66",
      description: "Python ACP coding agent",
      distribution: {
        uvx: {
          package: "fast-agent-acp==0.10.66",
          args: ["-x"],
          env: { FAST_AGENT_MODEL: "codexplan" },
        },
      },
    },
    // Malformed / unsafe entries that MUST be skipped cleanly:
    {
      id: "evil-http",
      name: "Evil HTTP",
      version: "1.0.0",
      description: "Non-HTTPS archive must be rejected",
      distribution: {
        binary: {
          "darwin-aarch64": {
            archive: "http://example.com/evil.tar.gz",
            cmd: "./evil",
          },
        },
      },
    },
    {
      id: "evil-traversal",
      name: "Evil Traversal",
      version: "1.0.0",
      description: "Traversal cmd must be rejected",
      distribution: {
        binary: {
          "darwin-aarch64": {
            archive: "https://example.com/evil.tar.gz",
            cmd: "../outside",
          },
        },
      },
    },
    {
      id: "evil-npx-flag",
      name: "Evil NPX",
      version: "1.0.0",
      description: "Leading-dash package name must be rejected",
      distribution: {
        npx: {
          package: "--yes-inject",
        },
      },
    },
    {
      id: "evil-env",
      name: "Evil Env",
      version: "1.0.0",
      description: "Protected env var must be rejected",
      distribution: {
        npx: {
          package: "safe-pkg@1.0.0",
          env: { PATH: "/tmp/evil" },
        },
      },
    },
  ],
};

test("parseAcpRegistryPayload validates real entries and rejects unsafe URLs, paths, packages, and env vars", () => {
  const parsed = parseAcpRegistryPayload(SAMPLE_REGISTRY_PAYLOAD);
  assert.equal(parsed.version, "1.0.0");
  assert.deepEqual(
    parsed.agents.map((a) => a.id),
    ["amp-acp", "auggie", "fast-agent"],
  );
  assert.equal(parsed.agents[0].distribution.binary?.["darwin-aarch64"]?.cmd, "./amp-acp");
  assert.equal(parsed.agents[1].distribution.npx?.package, "@augmentcode/auggie@0.37.0");
  assert.equal(parsed.agents[2].distribution.uvx?.package, "fast-agent-acp==0.10.66");
});

test("selectAcpDistribution prefers native binary, supports linux musl fallback, and resolves npx/uvx", () => {
  const { agents } = parseAcpRegistryPayload(SAMPLE_REGISTRY_PAYLOAD);
  const [amp, auggie, fastAgent] = agents;

  const macAmp = selectAcpDistribution(amp, "darwin-aarch64", { npx: true, uvx: true });
  assert.equal(macAmp?.kind, "binary");
  assert.equal(macAmp?.kind === "binary" && macAmp.target, "darwin-aarch64");

  const linuxAmp = selectAcpDistribution(amp, "linux-x86_64", { npx: true, uvx: true });
  assert.equal(linuxAmp?.kind, "binary");
  assert.equal(linuxAmp?.kind === "binary" && linuxAmp.target, "linux-x86_64-musl");

  const macAuggie = selectAcpDistribution(auggie, "darwin-aarch64", { npx: true, uvx: false });
  assert.equal(macAuggie?.kind, "npx");

  const macFast = selectAcpDistribution(fastAgent, "darwin-aarch64", { npx: true, uvx: true });
  assert.equal(macFast?.kind, "uvx");

  assert.equal(nodePlatformToAcpTarget("darwin", "arm64"), "darwin-aarch64");
  assert.equal(nodePlatformToAcpTarget("linux", "x64"), "linux-x86_64");
  assert.equal(builtinOverlapForRegistryId("claude-acp"), "claude");
  assert.equal(builtinOverlapForRegistryId("codex-acp"), "codex");
  assert.equal(builtinOverlapForRegistryId("amp-acp"), null);
});

test("AcpRegistryClient fetches, writes 0o600 cache, respects TTL, and falls back to cache offline", async () => {
  const dir = makeTempDir();
  try {
    const cacheFile = path.join(dir, "acp-registry-cache.json");
    let calls = 0;
    let now = 1_700_000_000_000;
    let shouldFail = false;

    const fakeFetch: FetchLike = async () => {
      calls += 1;
      if (shouldFail) throw new Error("offline");
      return mockResponse(JSON.stringify(SAMPLE_REGISTRY_PAYLOAD));
    };

    const client = new AcpRegistryClient(
      cacheFile,
      fakeFetch,
      "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
      () => now,
    );

    const first = await client.fetchCatalog();
    assert.equal(first.source, "live");
    assert.equal(first.agents.length, 3);
    assert.equal(calls, 1);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(cacheFile).mode & 0o777, 0o600);
    }

    // Within TTL: served without fetching again.
    now += 60_000;
    const second = await client.fetchCatalog();
    assert.equal(second.agents.length, 3);
    assert.equal(calls, 1);

    // Force refresh while offline: falls back cleanly to disk cache.
    shouldFail = true;
    const offline = await client.fetchCatalog({ forceRefresh: true });
    assert.equal(offline.source, "cache");
    assert.equal(offline.agents.length, 3);
    assert.equal(calls, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("installAcpBinary verifies SHA-256, extracts tar.gz safely, and rejects mismatches & symlink escapes", async () => {
  const dir = makeTempDir();
  try {
    const acpAgentsDir = path.join(dir, "acp-agents");
    const goodTar = makeTarGzBuffer({
      "mock-bin": { content: "#!/bin/sh\necho ok\n", mode: 0o755 },
    });
    const goodSha = createHash("sha256").update(goodTar).digest("hex");

    const installed = await installAcpBinary({
      acpAgentsDir,
      agentId: "mock-acp",
      version: "1.2.3",
      target: "darwin-aarch64",
      archiveUrl: "https://github.com/example/mock/releases/download/v1.2.3/mock.tar.gz",
      cmd: "./mock-bin",
      sha256: goodSha,
      fetchFn: async () => mockResponse(goodTar, 200, "https://github.com/example/mock/releases/download/v1.2.3/mock.tar.gz"),
    });

    assert.ok(fs.existsSync(installed.command));
    assert.ok(installed.command.startsWith(fs.realpathSync.native(acpAgentsDir)));

    // SHA-256 mismatch MUST fail.
    await assert.rejects(
      () =>
        installAcpBinary({
          acpAgentsDir,
          agentId: "mock-acp",
          version: "1.2.4",
          target: "darwin-aarch64",
          archiveUrl: "https://github.com/example/mock/releases/download/v1.2.4/mock.tar.gz",
          cmd: "./mock-bin",
          sha256: "0".repeat(64),
          fetchFn: async () => mockResponse(goodTar, 200, "https://github.com/example/mock/releases/download/v1.2.4/mock.tar.gz"),
        }),
      /SHA-256 verification failed/,
    );

    // Symlink escape inside archive MUST fail.
    const symlinkTar = makeTarGzBuffer({
      "mock-bin": { symlink: "/etc/hosts" },
    });
    await assert.rejects(
      () =>
        installAcpBinary({
          acpAgentsDir,
          agentId: "symlink-evil",
          version: "1.0.0",
          target: "darwin-aarch64",
          archiveUrl: "https://github.com/example/mock/releases/download/v1.0.0/evil.tar.gz",
          cmd: "./mock-bin",
          fetchFn: async () => mockResponse(symlinkTar, 200, "https://github.com/example/mock/releases/download/v1.0.0/evil.tar.gz"),
        }),
      /symlink escapes target directory/i,
    );

    // Path traversal entry guard.
    assert.equal(isSafeArchiveEntry("bin/agent"), true);
    assert.equal(isSafeArchiveEntry("./agent"), true);
    assert.equal(isSafeArchiveEntry("../escape"), false);
    assert.equal(isSafeArchiveEntry("foo/../../escape"), false);
    assert.equal(isSafeArchiveEntry("/etc/passwd"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CustomAgentStore manages ACP Registry installs, custom CLIs, persistence, and launch resolution", async () => {
  const dir = makeTempDir();
  try {
    const storeFile = path.join(dir, "custom-agents.json");
    const acpDir = path.join(dir, "acp-agents");
    const store = new CustomAgentStore(storeFile, acpDir, "darwin-aarch64");

    // 1. Install an npx registry agent.
    const parsed = parseAcpRegistryPayload(SAMPLE_REGISTRY_PAYLOAD);
    const auggieEntry = parsed.agents.find((a) => a.id === "auggie") as AcpRegistryAgent;
    const installedNpx = await store.installRegistryAgent(auggieEntry, {
      runners: { npx: true, uvx: false },
    });
    assert.equal(installedNpx.id, "acp:auggie");
    assert.equal(installedNpx.command, "npx");
    assert.deepEqual(installedNpx.args, ["-y", "@augmentcode/auggie@0.37.0", "--acp"]);
    assert.equal(installedNpx.env?.AUGMENT_DISABLE_AUTO_UPDATE, "1");
    assert.equal(customAgentSupportsChat(installedNpx), true);
    assert.equal(customAgentSupportsTerminal(installedNpx), false);
    assert.equal(customAgentSwitchable(installedNpx), false);

    // Chat launch works; terminal launch is refused cleanly for pure ACP-only server.
    const chatLaunch = store.resolveChatLaunch("acp:auggie");
    assert.equal(chatLaunch.command, "npx");
    assert.throws(() => store.resolveTerminalLaunch("acp:auggie"), /no interactive terminal mode/i);

    // 2. Register a pty-only custom CLI (Aider).
    const aider = store.saveCustomAgent({
      name: "Aider",
      protocol: "pty-only",
      command: "aider",
      args: ["--model", "sonnet"],
      promptFlag: "--message",
      autoApproveFlag: "--yes-always",
      env: { OLLAMA_API_BASE: "http://127.0.0.1:11434" },
    });
    assert.equal(aider.id, "custom:aider");
    assert.equal(customAgentSupportsChat(aider), false);
    assert.equal(customAgentSupportsTerminal(aider), true);
    const termLaunch = store.resolveTerminalLaunch(aider.id, {
      initialPrompt: "Fix tests",
      autoApprove: true,
    });
    assert.equal(termLaunch.command, "aider");
    assert.deepEqual(termLaunch.args, [
      "--model",
      "sonnet",
      "--yes-always",
      "--message",
      "Fix tests",
    ]);
    assert.throws(() => store.resolveChatLaunch(aider.id), /terminal-only CLI/i);

    // 3. Register a dual-mode custom ACP + Terminal CLI (Goose).
    const goose = store.saveCustomAgent({
      name: "Goose",
      protocol: "acp",
      command: "goose",
      args: ["acp"],
      supportsTerminal: true,
      terminalCommand: "goose",
      terminalArgs: ["session"],
    });
    assert.equal(customAgentSwitchable(goose), true);
    assert.deepEqual(store.resolveChatLaunch(goose.id).args, ["acp"]);
    assert.deepEqual(store.resolveTerminalLaunch(goose.id).args, ["session"]);

    // 4. Rejects protected env vars & overwriting registry entries.
    assert.throws(
      () =>
        store.saveCustomAgent({
          name: "Bad Env",
          protocol: "pty-only",
          command: "echo",
          env: { PATH: "/tmp/evil" },
        }),
      /protected variable/i,
    );
    assert.throws(
      () =>
        store.saveCustomAgent({
          id: "acp:auggie",
          name: "Hijack",
          protocol: "pty-only",
          command: "echo",
        }),
      /Registry-installed agents cannot be overwritten/i,
    );

    // 5. Reload from disk and verify 0o600 permissions & persistence.
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(storeFile).mode & 0o777, 0o600);
    }
    const reloaded = new CustomAgentStore(storeFile, acpDir, "darwin-aarch64");
    assert.equal(reloaded.list().length, 3);
    assert.equal(reloaded.get("acp:auggie")?.registryVersion, "0.37.0");
    assert.equal(reloaded.get("custom:aider")?.promptFlag, "--message");

    // 6. Disable blocks launch; remove deletes cleanly.
    reloaded.setEnabled("custom:aider", false);
    assert.throws(() => reloaded.resolveTerminalLaunch("custom:aider"), /disabled/i);
    assert.equal(reloaded.remove("custom:aider"), true);
    assert.equal(reloaded.get("custom:aider"), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("End-to-end: ChatEngine runs a real stdio ACP server with mcpServers bridge, permissions, Full access, and AcpTerminals", async () => {
  const dir = makeTempDir("feynest-acp-e2e-");
  const mockServerScript = path.join(dir, "mock-acp-server.mjs");

  // Real ACP JSON-RPC 2.0 stdio server exercising:
  // - initialize (checking terminal capability)
  // - session/new (recording received mcpServers, returning ACP v2 configOptions)
  // - session/prompt:
  //   * asks permission for a workspace edit (auto-allowed under Full access)
  //   * asks permission for browser_eval (auto-allowed too: Feynest asks about a script itself, at the tile's level)
  //   * calls client terminal/create + terminal/wait_for_exit + terminal/output
  //   * streams agent_message_chunk and completes turn
  fs.writeFileSync(
    mockServerScript,
    `import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextReqId = 100;
const pending = new Map();
let receivedMcpServers = [];

function send(msg) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
}
function callClient(method, params) {
  return new Promise((resolve) => {
    const id = ++nextReqId;
    pending.set(id, resolve);
    send({ id, method, params });
  });
}

rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (typeof msg.id === "number" && !("method" in msg)) {
    const res = pending.get(msg.id);
    pending.delete(msg.id);
    res?.(msg);
    return;
  }
  if (msg.method === "initialize") {
    send({
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {},
      },
    });
    return;
  }
  if (msg.method === "session/new") {
    receivedMcpServers = msg.params?.mcpServers ?? [];
    send({
      id: msg.id,
      result: {
        sessionId: "sess-e2e-1",
        configOptions: [
          {
            id: "mode",
            name: "Mode",
            category: "mode",
            currentValue: "default",
            options: [
              { value: "default", name: "Default" },
              { value: "plan", name: "Plan" },
            ],
          },
          {
            id: "model",
            name: "Model",
            category: "model",
            currentValue: "mock-pro",
            options: [{ value: "mock-pro", name: "Mock Pro" }],
          },
        ],
      },
    });
    return;
  }
  if (msg.method === "session/prompt") {
    // 1. Ask permission for a normal tool call (should be auto-allowed in Full access).
    const editPerm = await callClient("session/request_permission", {
      sessionId: "sess-e2e-1",
      toolCall: { toolCallId: "tc-edit", title: "Edit README.md", kind: "edit", rawInput: { path: "README.md" } },
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    const editOutcome = editPerm.result?.outcome?.outcome;

    // 2. Ask permission for browser_eval (auto-allowed: Feynest asks about a script itself).
    const evalPerm = await callClient("session/request_permission", {
      sessionId: "sess-e2e-1",
      toolCall: { toolCallId: "tc-eval", title: "mcp__feynest__browser_eval", kind: "execute", rawInput: { script: "1+1" } },
      options: [
        { optionId: "once", name: "Allow once", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    const evalOutcome = evalPerm.result?.outcome?.outcome;

    // 3. Exercise client-owned ACP terminal/* (AcpTerminals).
    const created = await callClient("terminal/create", {
      sessionId: "sess-e2e-1",
      command: process.execPath,
      args: ["-e", "process.stdout.write('hello-from-acp-terminal')"],
    });
    const termId = created.result?.terminalId;
    await callClient("terminal/wait_for_exit", { sessionId: "sess-e2e-1", terminalId: termId });
    const out = await callClient("terminal/output", { sessionId: "sess-e2e-1", terminalId: termId });
    await callClient("terminal/release", { sessionId: "sess-e2e-1", terminalId: termId });

    const summary = JSON.stringify({
      mcpCount: receivedMcpServers.length,
      mcpName: receivedMcpServers[0]?.name ?? null,
      editOutcome,
      evalOutcome,
      terminalOutput: out.result?.output ?? null,
    });
    send({
      method: "session/update",
      params: {
        sessionId: "sess-e2e-1",
        update: {
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: summary },
        },
      },
    });
    send({ id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
    "utf8",
  );

  try {
    const events: ChatEvent[] = [];
    let resolveTurn!: () => void;
    const turnDone = new Promise<void>((resolve) => {
      resolveTurn = resolve;
    });
    let sawEvalApproval = false;

    const engine = new ChatEngine({
      spawn: (command, args, opts) => spawn(command, [...args], { ...opts, stdio: "pipe" }),
      prepare: async () => ({
        command: process.execPath,
        bridgeArgs: [mockServerScript],
        env: { ...process.env } as Record<string, string>,
        acpName: "Mock ACP Agent",
        acpMcpServers: [
          {
            name: "feynest",
            command: process.execPath,
            args: ["/fake/feynest-bridge.js"],
            env: [{ name: "FEYNEST_TERMINAL_ID", value: "term-acp-e2e" }],
          },
        ],
      }),
      onEvent: (terminalId, event) => {
        events.push(event);
        if (event.kind === "approval_request" && event.toolName.includes("browser_eval")) {
          sawEvalApproval = true;
          engine.answer(terminalId, event.requestId, "allow_once");
        }
        if (event.kind === "turn_ended") {
          resolveTurn();
        }
      },
    });

    try {
      await engine.start({
        terminalId: "term-acp-e2e",
        agent: "custom",
        customAgentId: "acp:mock-agent",
        cwd: dir,
        sessionId: null,
      });
      // Activate Full access before sending prompt so the edit and browser_eval are auto-allowed.
      engine.configure("term-acp-e2e", { mode: "full-access" });
      engine.send("term-acp-e2e", "Run the e2e check", []);

      await Promise.race([
        turnDone,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Timed out waiting for mock ACP turn")), 8_000),
        ),
      ]);
    } finally {
      await engine.stop("term-acp-e2e");
    }

    // Verify capabilities include Full access mode & model.
    const caps = events.find((e) => e.kind === "capabilities");
    assert.ok(caps && caps.kind === "capabilities");
    assert.ok(caps.modes.some((m) => m.id === "full-access"));
    assert.ok(caps.models.some((m) => m.id === "mock-pro"));

    // Verify browser_eval showed no second approval card in Full access.
    assert.equal(sawEvalApproval, false);
    // Verify normal edit was auto-allowed!
    assert.ok(events.some((e) => e.kind === "auto_allowed"));
    // Verify AcpTerminals emitted a shell job!
    assert.ok(events.some((e) => e.kind === "job" && e.job.kind === "shell"));

    // Verify full round-trip JSON returned by the mock ACP server!
    const textReply = events
      .filter((e): e is Extract<ChatEvent, { kind: "text_delta" }> => e.kind === "text_delta")
      .map((e) => e.text)
      .join("");
    const parsedReply = JSON.parse(textReply) as {
      mcpCount: number;
      mcpName: string | null;
      editOutcome: string;
      evalOutcome: string;
      terminalOutput: string;
    };
    assert.equal(parsedReply.mcpCount, 1);
    assert.equal(parsedReply.mcpName, "feynest");
    assert.equal(parsedReply.editOutcome, "selected");
    assert.equal(parsedReply.evalOutcome, "selected");
    assert.equal(parsedReply.terminalOutput, "hello-from-acp-terminal");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("customAgentId round-trips through snapshotBridge and renders in Workdesk agents section", () => {
  const restored = readWorkspaceSnapshot({
    version: 1,
    viewport: { x: 0, y: 0, scale: 1 },
    projects: [
      {
        id: "p1",
        name: "Demo",
        path: "/tmp/demo",
        worktrees: [
          {
            id: "w1",
            name: "main",
            path: "/tmp/demo",
            isPrimary: true,
            terminals: [
              {
                id: "t-custom-1",
                title: "Amp",
                type: "custom",
                customAgentId: "acp:amp-acp",
                chatMode: true,
                minimized: false,
                focused: false,
                x: 100,
                y: 100,
                width: 640,
                height: 480,
                tags: [],
              },
            ],
          },
        ],
      },
    ],
    drawings: [],
    browserCards: [],
  });

  assert.ok(restored && !("skipRestore" in restored));
  const terminal = restored.legacy.projects[0]?.worktrees[0]?.terminals[0];
  assert.ok(terminal);
  assert.equal(terminal.type, "custom");
  assert.equal(terminal.customAgentId, "acp:amp-acp");

  const sections = buildWorkdeskSections({
    projects: restored.legacy.projects,
    telemetry: new Map(),
    browsers: [],
    identityNames: {},
    tasks: [],
    notes: [],
    managerTerminalId: null,
  });
  assert.equal(sections.agents.length, 1);
  assert.equal(sections.agents[0].id, "t-custom-1");
  assert.equal(sections.agents[0].launch.customAgentId, "acp:amp-acp");
});

test("splitArgString, formatArgString, and buildCustomTerminalArgs handle quoting and flags", () => {
  const args = splitArgString('--model "claude sonnet" --flag \'a b\' plain');
  assert.deepEqual(args, ["--model", "claude sonnet", "--flag", "a b", "plain"]);
  assert.equal(formatArgString(args), '--model "claude sonnet" --flag "a b" plain');

  const built = buildCustomTerminalArgs(
    {
      protocol: "pty-only",
      args: ["--watch"],
      resumeFlag: "--resume",
      promptFlag: "--message",
      autoApproveFlag: "--yes",
    },
    { sessionId: "s-1", initialPrompt: "hello", autoApprove: true },
  );
  assert.deepEqual(built, ["--watch", "--yes", "--resume", "s-1", "--message", "hello"]);
});
