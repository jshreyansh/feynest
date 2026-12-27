import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApiServer } from "../electron/api-server.ts";
import type { DelegationTerminal } from "../electron/delegation-policy.ts";

function setup(t: { after(fn: () => void): void }, cap = 8) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "delegation-api-"));
  const terminals = new Map<string, DelegationTerminal>();
  const nodes = new Map<string, any>();
  const watches: any[] = [], prompts: any[] = [], connects: any[] = [];
  const add = (id: string, parent?: string, manager = false) => {
    const terminal: DelegationTerminal = { id, type: "codex", here: true, manager, workdesk: "desk", worktree: "/repo", origin: parent ? "agent" : "user", openedBy: parent, autoApprove: false };
    terminals.set(id, terminal);
    nodes.set(id, { id, kind: "terminal", startedBy: parent ? `terminal:${parent}` : "user", terminalType: "codex", worktreePath: "/repo", ptyId: 1 });
    return terminal;
  };
  add("root"); add("manager", undefined, true); add("other");
  const api = new ApiServer({
    getWindow: () => null, wireStatePath: path.join(dir, "wire.json"), workerCaps: { terminals: cap, browsers: 8 },
    nodeEvents: { append() {} }, telemetryService: { getTerminalSnapshot: () => null },
    recordDecision() {}, recordAgentPrompt: (p: unknown) => prompts.push(p),
    watches: { notePromptSent() {}, dropFor: () => 0, episodeOf: () => undefined, register: (w: unknown) => { watches.push(w); return { watch_id: `w${watches.length}`, state: "watching", confidence: "full" }; } },
  } as any);
  const internal = api as any;
  internal.taskTerminal = async (id: string) => terminals.get(id) ?? null;
  internal.findNode = async (id: string) => nodes.get(id) ?? null;
  internal.submitToTerminal = async () => ({ ok: true });
  internal.terminalBusyState = async () => "idle";
  internal.reachesAgent = async (from: string, to: string) => from === "root" && to === "other";
  internal.execRenderer = async (script: string) => {
    const call = /window\.__tcApi\.(\w+)\((.*)\)$/.exec(script)!;
    const args = JSON.parse(`[${call[2]}]`);
    switch (call[1]) {
      case "workdeskManager": return { here: terminals.get(args[0])?.here === true, manager: "Manager" };
      case "isWorkspaceManager": return terminals.get(args[0])?.manager === true;
      case "getActiveCanvasId": return "desk";
      case "countManagerWorkers": return { terminals: [...nodes.values()].filter((n) => n.kind === "terminal" && n.startedBy !== "user").length, browsers: 0 };
      case "spawnTerminal": {
        const opts = args[0], id = `worker${nodes.size}`;
        const terminal = add(id, opts.requesterTerminalId);
        Object.assign(terminal, { delegationDepth: opts.delegationDepth, delegationRootId: opts.delegationRootId, autoApprove: opts.autoApprove });
        return { ok: true, id, ...opts };
      }
      case "connectNodes": connects.push(args); return { ok: true };
      case "closeNode": terminals.delete(args[0].id); nodes.delete(args[0].id); return { ok: true };
      case "getProjects": return [{ id: "p", worktrees: [{ id: "w", path: "/repo" }] }];
      default: throw new Error(`Unexpected renderer operation ${call[1]}`);
    }
  };
  const route = (actor: string | null, operation: string, body: unknown = {}) => {
    const url = new URL(`http://localhost/terminal/${actor ?? "root"}/${operation}`);
    return internal.route("POST", url.pathname, url, body, actor);
  };
  t.after(() => { api.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { api, internal, route, add, terminals, nodes, watches, prompts, connects };
}
const forbidden = (err: { status?: number }) => err.status === 403;

test("root coexists with manager, spawns with watch, controls own nodes, and preserves orphans", async (t) => {
  const h = setup(t);
  const worker = await h.route("root", "spawn-terminal", { type: "codex", prompt: "Review", watch: true });
  assert.equal(worker.watch_id, "w1");
  assert.equal(worker.requesterTerminalId, "root");
  assert.equal(worker.autoApprove, false);
  assert.equal(worker.delegationDepth, 1);
  assert.equal(h.watches[0].subscriberId, "root");
  h.nodes.set("note", { kind: "note", id: "note", startedBy: "terminal:root" });
  await h.route("root", "connect-nodes", { source: { kind: "note", id: "note" }, target: { kind: "terminal", id: worker.id } });
  await h.route("root", "send-prompt", { id: worker.id, prompt: "Continue" });
  assert.match(h.prompts.at(-1).text, /From agent terminal:root/);
  await h.route("root", "watch", { id: worker.id });
  await assert.rejects(h.route(worker.id, "spawn-terminal", { type: "codex", approved: true }), forbidden);
  // Closing a parent never closes or reclassifies children.
  h.terminals.delete("root"); h.nodes.delete("root");
  assert.ok(h.nodes.has(worker.id));
  await assert.rejects(h.internal.spawnWorker(worker.id, { type: "codex", approved: true }), (e: any) => e.code === "orphaned_worker");
});

test("manager and non-manager contend for the same final worker slot", async (t) => {
  const h = setup(t, 1);
  const results = await Promise.allSettled([
    h.route("root", "spawn-terminal", { type: "codex", watch: true }),
    h.route("manager", "spawn-terminal", { type: "codex", watch: true }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.code, "worker_cap_reached");
});

test("cross-tree prompt/connect/close are denied; explicit ask-wire watch remains allowed", async (t) => {
  const h = setup(t);
  const child = h.add("own", "root");
  h.add("manager-worker", "manager");
  for (const id of ["manager-worker", "manager", "other"]) {
    await assert.rejects(h.route("root", "send-prompt", { id, prompt: "Stop" }), forbidden);
    await assert.rejects(h.route("root", "close-node", { kind: "terminal", id, force: true }), forbidden);
    await assert.rejects(h.route("root", "connect-nodes", { source: { kind: "terminal", id: "own" }, target: { kind: "terminal", id } }), forbidden);
  }
  await h.route("root", "watch", { id: "other" });
  await assert.rejects(h.route("root", "watch", { id: "manager-worker" }), forbidden);
  await h.route("root", "close-node", { kind: "terminal", id: child.id });
  assert.equal(h.nodes.has(child.id), false);
});

test("identity and global manager gates precede effects, including role reassignment", async (t) => {
  const h = setup(t);
  for (const actor of [null, "other"]) {
    const url = new URL("http://localhost/terminal/manager/spawn-terminal");
    await assert.rejects(h.internal.route("POST", url.pathname, url, { type: "codex" }, actor), forbidden);
  }
  for (const operation of ["start-task", "end-task", "handover"]) await assert.rejects(h.route("root", operation, { goal: "x", body: "x" }), forbidden);
  h.terminals.get("manager")!.manager = false;
  await assert.rejects(h.route("manager", "start-task", { goal: "x" }), forbidden);
  assert.equal(h.nodes.size, 3);
});

test("CLI metadata, parent spoofing and body approvals cannot bypass launch policy", async (t) => {
  const h = setup(t);
  h.add("child", "root");
  const url = new URL("http://localhost/terminal/create");
  for (const extra of [{}, { workflowId: "w", assignmentId: "a", repoPath: "/repo" }, { approved: true }, { parentTerminalId: "manager" }, { autoApprove: true }]) {
    await assert.rejects(h.internal.route("POST", url.pathname, url, { requester: "child", worktree: "/repo", type: "codex", ...extra }, "child"), forbidden);
  }
  await assert.rejects(h.internal.route("POST", url.pathname, url, { requester: "manager", worktree: "/repo" }, "root"), forbidden);
  const destroy = new URL("http://localhost/terminal/manager");
  await assert.rejects(h.internal.route("DELETE", destroy.pathname, destroy, {}, "root"), forbidden);
});

test("authorizeWorkerLaunch blocks plan/read-only/custom-restricted parent chats even when approved", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "delegation-auth-"));
  const parentModes = new Map<string, string>([
    ["root-plan", "plan"],
    ["root-ro", "read-only"],
    ["root-custom", "strict-audit"],
    ["root-auto", "auto"],
  ]);
  const terminals = new Map<string, DelegationTerminal>();
  const nodes = new Map<string, any>();
  for (const id of parentModes.keys()) {
    terminals.set(id, { id, type: "codex", here: true, manager: false, workdesk: "desk", worktree: "/repo", origin: "user", autoApprove: false });
    nodes.set(id, { id, kind: "terminal", startedBy: "user", terminalType: "codex", worktreePath: "/repo", ptyId: 1 });
  }
  const WRITE_CAPABLE = new Set(["default", "auto", "build", "acceptedits", "auto-accept-edits", "full-access", "bypasspermissions", "yolo"]);
  const api = new ApiServer({
    getWindow: () => null,
    wireStatePath: path.join(dir, "wire.json"),
    workerCaps: { terminals: 8, browsers: 8 },
    nodeEvents: { append() {} },
    telemetryService: { getTerminalSnapshot: () => null, registerTerminal() {} },
    noteLaunchPrompt() {},
    recordDecision() {},
    recordAgentPrompt() {},
    authorizeWorkerLaunch: async (parent: string, type: string) => {
      const mode = parentModes.get(parent);
      if (mode && !WRITE_CAPABLE.has(mode.trim().toLowerCase())) {
        throw Object.assign(new Error(`Parent in ${mode} cannot spawn ${type}`), { status: 403, code: "permission_attenuation_failed" });
      }
    },
  } as any);
  const internal = api as any;
  internal.taskTerminal = async (id: string) => terminals.get(id) ?? null;
  internal.findNode = async (id: string) => nodes.get(id) ?? null;
  internal.execRenderer = async (script: string) => {
    const call = /window\.__tcApi\.(\w+)\((.*)\)$/.exec(script)!;
    const args = JSON.parse(`[${call[2]}]`);
    switch (call[1]) {
      case "isWorkspaceManager": return false;
      case "getActiveCanvasId": return "desk";
      case "countManagerWorkers": return { terminals: 0, browsers: 0 };
      case "getProjects": return [{ id: "p", worktrees: [{ id: "w", path: "/repo" }] }];
      case "spawnTerminal": return { ok: true, id: "w-mcp", ...args[0] };
      case "addTerminal": return { id: "w-cli" };
      default: throw new Error(`Unexpected ${call[1]}`);
    }
  };
  t.after(() => { api.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  for (const restricted of ["root-plan", "root-ro", "root-custom"]) {
    await assert.rejects(
      internal.spawnWorker(restricted, { type: "codex", approved: true }),
      (e: any) => e.status === 403 && e.code === "permission_attenuation_failed",
    );
    const cliUrl = new URL("http://localhost/terminal/create");
    await assert.rejects(
      internal.route("POST", cliUrl.pathname, cliUrl, { requester: restricted, worktree: "/repo", type: "codex" }, restricted),
      (e: any) => e.status === 403 && e.code === "permission_attenuation_failed",
    );
  }

  // Normal write-capable parent succeeds on both MCP and CLI routes
  const mcpRes = await internal.spawnWorker("root-auto", { type: "codex" });
  assert.equal(mcpRes.ok, true);
  assert.equal(mcpRes.id, "w-mcp");
  const cliUrl = new URL("http://localhost/terminal/create");
  const cliRes = await internal.route("POST", cliUrl.pathname, cliUrl, { requester: "root-auto", worktree: "/repo", type: "codex", prompt: "Inspect" }, "root-auto");
  assert.equal(cliRes.id, "w-cli");
});
