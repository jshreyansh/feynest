import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

import { BridgeEndpoint, bridgeCallerFrom, type BridgeCaller } from "../feynest-bridge/src/endpoint.ts";
import { listBridgeTools } from "../feynest-bridge/src/list-tools.ts";
import { buildConnector } from "../feynest-bridge/native/build.mjs";
import { findBridgeConnector } from "../electron/agent-launch.ts";

/**
 * The native connector (feynest-bridge/native/feynest-mcp.c) against the endpoint
 * that serves it (feynest-bridge/src/endpoint.ts), over a real HTTP server and
 * a real port file: what an agent sees through it must be what the Node
 * bridge gave it.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-connector-test-"));
const connector = path.join(dir, "feynest-mcp");
const built = buildConnector(connector);
const skip = built ? false : "the native connector can't be built here";

const API_TOKEN = "api-token-1";
const TERMINAL = "1700000000000-1";
const TERMINAL_TOKEN = "terminal-proof-1";

interface ApiCall {
  method: string;
  path: string;
  body: unknown;
  verified: string | null;
}

/** A stand-in for Feynest: its /mcp route, with a scripted API behind the tools. */
class FakeFeynest {
  calls: ApiCall[] = [];
  /** Answers per API path; a function may hold the call open. */
  answers = new Map<string, (call: ApiCall) => Promise<unknown> | unknown>();
  endpoint = new BridgeEndpoint({
    api: (caller: BridgeCaller) => async <T,>(method: string, apiPath: string, body?: unknown) => {
      const call = { method, path: apiPath, body, verified: caller.verified };
      this.calls.push(call);
      const answer = this.answers.get(apiPath);
      if (!answer) throw new Error(`Feynest API ${method} ${apiPath} failed: 404 {"error":"no route"}`);
      return (await answer(call)) as T;
    },
  });
  server!: http.Server;
  port = 0;

  async start(): Promise<number> {
    this.server = http.createServer((req, res) => {
      if (req.method !== "POST" || req.url !== "/mcp" || req.headers.authorization !== `Bearer ${API_TOKEN}`) {
        res.writeHead(401).end();
        return;
      }
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", async () => {
        const proved = req.headers["x-feynest-terminal-token"] === TERMINAL_TOKEN ? String(req.headers["x-feynest-terminal"]) : null;
        const answer = await this.endpoint.handle(bridgeCallerFrom(req.headers, proved), JSON.parse(data));
        const text = answer.body === null ? "" : JSON.stringify(answer.body);
        res.writeHead(answer.status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(text) });
        res.end(text);
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as { port: number }).port;
    return this.port;
  }

  async stop(): Promise<void> {
    this.endpoint.close();
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }
}

function writePortFile(file: string, port: number): void {
  fs.writeFileSync(file, `${port}\n${process.pid}\n${API_TOKEN}\n`);
}

/** The connector as an agent runs it: JSON-RPC lines in, lines out. */
class Agent {
  child: ChildProcessWithoutNullStreams;
  lines: unknown[] = [];
  private waiters: Array<() => void> = [];
  private nextId = 1;

  constructor(env: Record<string, string>) {
    this.child = spawn(connector, [], { env: { PATH: process.env.PATH ?? "", HOME: os.homedir(), ...env } });
    readline.createInterface({ input: this.child.stdout }).on("line", (line) => {
      this.lines.push(JSON.parse(line));
      for (const wake of this.waiters.splice(0)) wake();
    });
  }

  send(message: Record<string, unknown>): void {
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async request(method: string, params: unknown = {}): Promise<any> {
    const id = this.nextId++;
    this.send({ jsonrpc: "2.0", id, method, params });
    return this.answer(id);
  }

  async answer(id: number, timeoutMs = 10_000): Promise<any> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = this.lines.find((l: any) => l.id === id);
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`no answer for ${id}; got ${JSON.stringify(this.lines)}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 200);
      });
    }
  }

  callTool(name: string, args: Record<string, unknown> = {}): Promise<any> {
    return this.request("tools/call", { name, arguments: args });
  }

  async initialize(): Promise<any> {
    const init = await this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test-agent", version: "0" },
    });
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return init;
  }

  async exit(): Promise<number | null> {
    if (this.child.exitCode !== null) return this.child.exitCode;
    const done = new Promise<number | null>((resolve) => this.child.once("exit", (code) => resolve(code)));
    this.child.stdin.end();
    return done;
  }
}

async function withFeynest(run: (feynest: FakeFeynest, portFile: string) => Promise<void>): Promise<void> {
  const feynest = new FakeFeynest();
  const portFile = path.join(dir, `port-${Math.random().toString(16).slice(2)}`);
  writePortFile(portFile, await feynest.start());
  try {
    await run(feynest, portFile);
  } finally {
    await feynest.stop();
  }
}

const agentEnv = (portFile: string, extra: Record<string, string> = {}) => ({
  FEYNEST_PORT_FILE: portFile,
  FEYNEST_TERMINAL_ID: TERMINAL,
  FEYNEST_TERMINAL_TOKEN: TERMINAL_TOKEN,
  ...extra,
});

test("the agent gets the same server and tools through the connector as from the Node bridge", { skip }, async () => {
  await withFeynest(async (_feynest, portFile) => {
    const agent = new Agent(agentEnv(portFile));
    const init = await agent.initialize();
    assert.equal(init.result.serverInfo.name, "feynest");
    assert.match(init.result.instructions, /Feynest memory/);
    const listed = await agent.request("tools/list");
    const viaNode = await listBridgeTools();
    assert.deepEqual(
      listed.result.tools.map((t: any) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
      viaNode.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    );
    // A notification gets no answer: only the two requests were answered.
    assert.equal(agent.lines.length, 2);
    assert.equal(await agent.exit(), 0);
  });
});

test("a tool call reaches Feynest as the proved terminal and its answer comes back", { skip }, async () => {
  await withFeynest(async (feynest, portFile) => {
    feynest.answers.set("/browser/mine", () => ({ browsers: [{ id: "browser-1", title: "Docs" }] }));
    const agent = new Agent(agentEnv(portFile));
    await agent.initialize();
    const result = await agent.callTool("browser_list");
    assert.equal(result.result.isError, undefined);
    assert.match(result.result.content[0].text, /"browser-1"/);
    assert.deepEqual(feynest.calls.map((c) => [c.method, c.path, c.verified]), [["GET", "/browser/mine", TERMINAL]]);
    await agent.exit();
  });
});

test("without its proof the terminal's calls go unproved, in a session of their own", { skip }, async () => {
  await withFeynest(async (feynest, portFile) => {
    feynest.answers.set("/browser/mine", () => ({ browsers: [] }));
    const proved = new Agent(agentEnv(portFile));
    const unproved = new Agent(agentEnv(portFile, { FEYNEST_TERMINAL_TOKEN: "wrong" }));
    await proved.callTool("browser_list");
    await unproved.callTool("browser_list");
    assert.deepEqual(feynest.calls.map((c) => c.verified), [TERMINAL, null]);
    assert.equal(feynest.endpoint.sessionCount, 2);
    await proved.exit();
    await unproved.exit();
  });
});

test("a long call doesn't hold up another", { skip }, async () => {
  await withFeynest(async (feynest, portFile) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    feynest.answers.set(`/terminal/${TERMINAL}/handover`, async () => {
      await held;
      return { ok: true };
    });
    feynest.answers.set("/browser/mine", () => ({ browsers: [] }));
    const agent = new Agent(agentEnv(portFile));
    await agent.initialize();
    agent.send({ jsonrpc: "2.0", id: 100, method: "tools/call", params: { name: "update_handover", arguments: { body: "notes" } } });
    const quick = await agent.callTool("browser_list");
    assert.ok(quick.result);
    assert.equal(agent.lines.some((l: any) => l.id === 100), false, "the held call is still open");
    release();
    const slow = await agent.answer(100);
    assert.match(slow.result.content[0].text, /"ok": true/);
    await agent.exit();
  });
});

test("Feynest's refusal reaches the agent as a tool error, as from the Node bridge", { skip }, async () => {
  await withFeynest(async (feynest, portFile) => {
    feynest.answers.set("/browser/action", () => {
      throw new Error(`Feynest API POST /browser/action failed: 409 ${JSON.stringify({ error: "No browser is wired", code: "not_wired" })}`);
    });
    const agent = new Agent(agentEnv(portFile));
    const result = await agent.callTool("browser_snapshot");
    assert.equal(result.result.isError, true);
    assert.match(result.result.content[0].text, /Not wired to a browser yet/);
    await agent.exit();
  });
});

test("a Feynest that restarted on another port is found again, without a new handshake", { skip }, async () => {
  const first = new FakeFeynest();
  const portFile = path.join(dir, "port-restart");
  writePortFile(portFile, await first.start());
  first.answers.set("/browser/mine", () => ({ browsers: [], from: "first" }));
  const agent = new Agent(agentEnv(portFile));
  await agent.initialize();
  assert.match((await agent.callTool("browser_list")).result.content[0].text, /first/);
  await first.stop();

  const second = new FakeFeynest();
  writePortFile(portFile, await second.start());
  second.answers.set("/browser/mine", () => ({ browsers: [], from: "second" }));
  try {
    const again = await agent.callTool("browser_list");
    assert.match(again.result.content[0].text, /second/);
  } finally {
    await agent.exit();
    await second.stop();
  }
});

test("with Feynest gone, a request gets an error with its id instead of no answer", { skip }, async () => {
  const portFile = path.join(dir, "port-gone");
  // A port nothing listens on.
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  writePortFile(portFile, (probe.address() as { port: number }).port);
  await new Promise((resolve) => probe.close(resolve));
  const agent = new Agent(agentEnv(portFile, { FEYNEST_MCP_PATIENCE_MS: "300" }));
  agent.send({ jsonrpc: "2.0", id: "call-7", method: "tools/list", params: {} });
  const deadline = Date.now() + 10_000;
  while (!agent.lines.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  const [answer] = agent.lines as any[];
  assert.equal(answer.id, "call-7");
  assert.match(answer.error.message, /could not reach Feynest/);
  // A notification gets nothing back, even when it can't be sent.
  agent.send({ jsonrpc: "2.0", method: "notifications/initialized" });
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(agent.lines.length, 1);
  await agent.exit();
});

test("the memory brief Feynest wrote becomes the server's instructions; other files don't", { skip }, async () => {
  await withFeynest(async (_feynest, portFile) => {
    const brief = path.join(os.tmpdir(), `feynest-memory-${TERMINAL}-test.md`);
    fs.writeFileSync(brief, "BRIEF: the person prefers tabs.\n");
    const elsewhere = path.join(dir, "feynest-memory-elsewhere.md");
    fs.writeFileSync(elsewhere, "SECRET\n");
    try {
      const reads = new Agent(agentEnv(portFile, { FEYNEST_MEMORY_DELIVERED: "0", FEYNEST_MEMORY_BRIEF_FILE: brief }));
      assert.match((await reads.initialize()).result.instructions, /BRIEF: the person prefers tabs/);
      const refused = new Agent(agentEnv(portFile, { FEYNEST_MEMORY_DELIVERED: "0", FEYNEST_MEMORY_BRIEF_FILE: elsewhere }));
      const instructions = (await refused.initialize()).result.instructions;
      assert.doesNotMatch(instructions, /SECRET/);
      assert.match(instructions, /Feynest memory/);
      const delivered = new Agent(agentEnv(portFile, { FEYNEST_MEMORY_DELIVERED: "1" }));
      assert.match((await delivered.initialize()).result.instructions, /Your launch instructions contain the memory guidance/);
      await Promise.all([reads.exit(), refused.exit(), delivered.exit()]);
    } finally {
      fs.rmSync(brief, { force: true });
    }
  });
});

test("the connector is used only where it was built and isn't turned off", () => {
  const server = "/app/Resources/feynest-bridge/feynest-bridge.js";
  const there = (file: string) => file === "/app/Resources/feynest-bridge/feynest-mcp";
  assert.equal(findBridgeConnector(server, {}, there), "/app/Resources/feynest-bridge/feynest-mcp");
  assert.equal(findBridgeConnector(server, { FEYNEST_BRIDGE_NODE: "1" }, there), null);
  assert.equal(findBridgeConnector(server, {}, () => false), null);
});

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
