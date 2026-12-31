import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { ApiServer } from "../electron/api-server";
import { useCanvasRegistryStore } from "../src/stores/canvasRegistryStore";
import { buildSceneDocument } from "../src/canvas/sceneProjection";
import type { WorkspaceCanvas } from "../src/types/workspace";

function makeCanvas(id: string, name: string, folder: string, managerId: string): WorkspaceCanvas {
  return {
    id,
    name,
    createdAt: 1,
    workspaceManagerTerminalId: managerId,
    scene: buildSceneDocument({
      viewport: { x: 0, y: 0, scale: 1 },
      projects: [
        {
          id: `proj-${id}`,
          name,
          path: folder,
          collapsed: false,
          worktrees: [
            {
              id: `wt-${id}`,
              name: "main",
              path: folder,
              isPrimary: true,
              terminals: [
                {
                  id: managerId,
                  title: "Manager",
                  type: "antigravity",
                  x: 100,
                  y: 100,
                  width: 590,
                  height: 520,
                  focused: false,
                  minimized: false,
                  origin: "user",
                },
              ],
            },
          ],
        },
      ],
      drawings: [],
      browserCards: {},
    }),
  };
}

test("background workdesk manager can spawn, list, summarize, prompt, watch, and close workers scoped to its own workdesk", async () => {
  const recordedSpawns: string[] = [];
  const watchesRegistered: Array<{ subscriberId: string; targetId: string; workdesk: string }> = [];
  const delegationsBegun: Array<{ workdeskId: string; subscriberId: string; targetId: string }> = [];
  const promptsDelivered: Array<{ terminalId: string; ptyId: number; text: string }> = [];
  const closedCalls: string[] = [];

  const terminals: Record<string, {
    id: string;
    name: string;
    type: string;
    workdesk: string;
    worktree: string;
    ptyId: number | null;
    manager: boolean;
    here: boolean;
    origin?: "user" | "agent";
    openedBy?: string | null;
  }> = {
    "mgr-tacit": {
      id: "mgr-tacit",
      name: "Tacit Manager",
      type: "antigravity",
      workdesk: "desk-tacit",
      worktree: "/repo/tacit",
      ptyId: null,
      manager: true,
      here: false,
      origin: "user",
      openedBy: null,
    },
    "worker-bg": {
      id: "worker-bg",
      name: "Reviewer",
      type: "codex",
      workdesk: "desk-tacit",
      worktree: "/repo/tacit",
      ptyId: null,
      manager: false,
      here: false,
      origin: "agent",
      openedBy: "mgr-tacit",
    },
    "mgr-career": {
      id: "mgr-career",
      name: "Career Manager",
      type: "claude",
      workdesk: "desk-career",
      worktree: "/repo/career",
      ptyId: 101,
      manager: true,
      here: true,
      origin: "user",
      openedBy: null,
    },
  };

  const server = new ApiServer({
    getWindow: () => ({ isDestroyed: () => false, webContents: { isCrashed: () => false } }),
    wireStatePath: "/tmp/feynest-test-bg-workdesk-wire-state.json",
    ptyManager: {
      findByTerminal: (id: string) => (id === "worker-bg" ? 777 : undefined),
      write: () => {},
    } as any,
    telemetryService: {
      getTerminalSnapshot: () => null,
    } as any,
    projectScanner: {
      listWorktrees: () => [],
    } as any,
    memoryStore: {
      list: (_scope: string, place?: { workdeskId?: string | null }) => {
        if (place?.workdeskId === "desk-tacit") {
          return [{ name: "handover", kind: "handover", status: "active", body: "Tacit private handover", description: "", updated: "2026-12-31T00:00:00Z" }];
        }
        return [{ name: "handover", kind: "handover", status: "active", body: "Career private handover — MUST NOT LEAK", description: "", updated: "2026-12-31T00:00:00Z" }];
      },
    } as any,
    recallService: {
      digest: () => "digest",
    } as any,
    recordAgentPrompt: () => {},
    delegations: {
      activeWritersInFolder: () => [],
      beginAttempt: (input: { workdeskId: string; subscriberId: string; targetId: string }) => {
        delegationsBegun.push({ workdeskId: input.workdeskId, subscriberId: input.subscriberId, targetId: input.targetId });
        return { delegationId: "del-1", attemptId: "att-1" };
      },
      list: () => [],
    } as any,
    watches: {
      episodeOf: () => 1,
      notePromptSent: () => 2,
      register: (input: { subscriberId: string; targetId: string; workdesk: string }) => {
        watchesRegistered.push({ subscriberId: input.subscriberId, targetId: input.targetId, workdesk: input.workdesk });
        return { watch_id: "w-1", state: "watching", confidence: "high" };
      },
      unwatch: (_caller: string, watchId: string) => watchId === "w-1",
      dropFor: () => {},
    } as any,
    activity: {
      refresh: async () => {},
      busyState: () => ({ busy: false, reason: "idle" }),
      runningJobs: () => [],
      activity: () => null,
      declareBackgroundJob: () => ({ ok: true }),
    } as any,
    nodeEvents: {
      append: () => {},
    } as any,
    dataUrlToPngBuffer: () => Buffer.alloc(0),
  } as any);

  const internal = server as any;
  internal.workerAdmission = {
    admit: async (_kind: string, _caller: string, fn: () => Promise<unknown>) => fn(),
  };
  internal.submitToTerminal = async (req: { terminalId: string; ptyId: number; text: string }) => {
    promptsDelivered.push({ terminalId: req.terminalId, ptyId: req.ptyId, text: req.text });
    return { ok: true };
  };
  internal.execRenderer = async (code: string) => {
    if (code.startsWith("window.__tcApi.taskTerminal(")) {
      const id = JSON.parse(code.slice("window.__tcApi.taskTerminal(".length, -1));
      return terminals[id] ?? null;
    }
    if (code === "window.__tcApi.getActiveCanvasId()") return "desk-career";
    if (code.startsWith("window.__tcApi.workdeskManager(")) return { here: false, manager: "Career Manager" };
    if (code.startsWith("window.__tcApi.isWorkspaceManager(")) return false;
    if (code.startsWith("window.__tcApi.getWorkspaceLiveSummary(")) {
      const deskId = JSON.parse(code.slice("window.__tcApi.getWorkspaceLiveSummary(".length, -1));
      return {
        terminalCount: deskId === "desk-tacit" ? 2 : 5,
        browserCount: 0,
        noteCount: 0,
        connectionCount: 1,
        statusCounts: { idle: 2 },
        files: [],
      };
    }
    if (code.startsWith("window.__tcApi.getProjects(")) {
      const arg = code.slice("window.__tcApi.getProjects(".length, -1).trim();
      const deskId = arg ? JSON.parse(arg) : "desk-career";
      return deskId === "desk-tacit"
        ? [{ path: "/repo/tacit", worktrees: [{ path: "/repo/tacit" }] }]
        : [{ path: "/repo/career", worktrees: [{ path: "/repo/career" }] }];
    }
    if (code.startsWith("window.__tcApi.listWorkspaceNodes(")) {
      return [{ kind: "terminal", id: "mgr-tacit", you: true }, { kind: "terminal", id: "worker-bg" }];
    }
    if (code.startsWith("window.__tcApi.spawnTerminal(")) {
      recordedSpawns.push(code);
      const opts = JSON.parse(code.slice("window.__tcApi.spawnTerminal(".length, -1));
      return { ok: true, id: opts.newTerminalId ?? "worker-new", name: opts.name ?? "Codex", x: 700, y: 100, folder: "/repo/tacit" };
    }
    if (code.startsWith("window.__tcApi.findPromptTarget(")) {
      const args = JSON.parse(`[${code.slice("window.__tcApi.findPromptTarget(".length, -1)}]`);
      const [id, deskId] = args;
      if (id === "worker-bg" && deskId === "desk-tacit") {
        return { kind: "terminal", id: "worker-bg", ptyId: null, terminalType: "codex", worktreePath: "/repo/tacit", startedBy: "terminal:mgr-tacit" };
      }
      if (id === "mgr-career" && deskId === "desk-career") {
        return { kind: "terminal", id: "mgr-career", ptyId: 101, terminalType: "claude", worktreePath: "/repo/career", startedBy: "user" };
      }
      return null;
    }
    if (code.startsWith("window.__tcApi.closeNode(")) {
      closedCalls.push(code);
      return { ok: true };
    }
    throw new Error(`Unexpected execRenderer call: ${code}`);
  };

  // 1. get_workspace_summary for background manager returns desk-tacit, NEVER active desk-career
  const summary = await internal.workspaceSummary("mgr-tacit");
  assert.equal(summary.terminalCount, 2);
  assert.deepEqual(summary.folders, ["/repo/tacit"]);
  assert.equal(summary.handover, "Tacit private handover");

  // 2. list_nodes for background manager gets its own workdesk
  const nodes = await internal.workspaceNodes("mgr-tacit", false);
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].id, "mgr-tacit");

  // 3. spawn_terminal succeeds on background workdesk and stamps desk-tacit (not desk-career)
  const spawned = await internal.spawnTerminal("mgr-tacit", {
    type: "codex",
    name: "Reviewer",
    prompt: "Review the diff",
    isolate: "shared",
  });
  assert.equal(spawned.ok, true);
  assert.equal(recordedSpawns.length, 1);
  assert.equal(delegationsBegun.length, 1);
  assert.equal(delegationsBegun[0].workdeskId, "desk-tacit");
  assert.equal(watchesRegistered.length, 1);
  assert.equal(watchesRegistered[0].workdesk, "desk-tacit");

  // 4. send_prompt_to_node reaches background worker even when renderer ptyId is null (via ptyManager fallback 777)
  const sent = await internal.sendPromptToNode("mgr-tacit", {
    id: "worker-bg",
    prompt: "Please check edge cases too",
    watch: true,
  });
  assert.equal(sent.ok, true);
  assert.equal(promptsDelivered.length, 1);
  assert.equal(promptsDelivered[0].ptyId, 777);
  assert.equal(watchesRegistered.at(-1)?.workdesk, "desk-tacit");

  // 5. send_prompt_to_node from desk-tacit CANNOT reach a terminal on active desk-career
  await assert.rejects(
    () => internal.sendPromptToNode("mgr-tacit", { id: "mgr-career", prompt: "cross-workdesk" }),
    (err: { status?: number; code?: string }) => err.status === 404 && err.code === "not_found",
  );

  // 6. watch_node, unwatch_node, report_background, and close_node (terminal) all work on background workdesk
  const watchRes = await internal.watchNodeFor("mgr-tacit", { id: "worker-bg" });
  assert.equal(watchRes.watch_id, "w-1");
  const unwatchRes = await internal.unwatchNodeFor("mgr-tacit", { watch_id: "w-1" });
  assert.equal(unwatchRes.ok, true);
  const bgReport = await internal.reportBackgroundFor("mgr-tacit", { kind: "service", label: "dev server" });
  assert.equal(bgReport.ok, true);
  const closeRes = await internal.closeNodeFor("mgr-tacit", { kind: "terminal", id: "worker-bg", reason: "done" });
  assert.equal(closeRes.ok, true);
  assert.equal(closedCalls.length, 1);

  // 7. Unknown/deleted terminal is still refused with 403
  await assert.rejects(
    () => internal.spawnTerminal("ghost-terminal", { type: "codex", prompt: "hi" }),
    (err: { status?: number }) => err.status === 403,
  );
});

test("canvasRegistryStore background canvas mutations isolate active vs background workdesks", () => {
  const active = makeCanvas("desk-career", "Career Central", "/repo/career", "mgr-career");
  const bg = makeCanvas("desk-tacit", "Tacit", "/repo/tacit", "mgr-tacit");
  useCanvasRegistryStore.getState().hydrate([active, bg], "desk-career");

  const added = useCanvasRegistryStore.getState().addTerminalToBackgroundCanvas(
    "desk-tacit",
    "proj-desk-tacit",
    "wt-desk-tacit",
    {
      id: "worker-1",
      title: "Codex",
      agentName: "Reviewer",
      type: "codex",
      status: "running",
      ptyId: 99,
      x: 720,
      y: 100,
      width: 590,
      height: 520,
      focused: false,
      minimized: false,
      origin: "agent",
      parentTerminalId: "mgr-tacit",
    },
    [
      {
        id: "conn-1",
        from: { kind: "terminal", id: "mgr-tacit" },
        to: { kind: "terminal", id: "worker-1" },
        createdAt: 1,
        origin: "spawn",
      },
    ],
  );
  assert.equal(added, true);
  // Active canvas is completely untouched; background canvas now has worker-1 (persisted without ptyId/status) and conn-1
  const afterAdd = useCanvasRegistryStore.getState().canvases;
  assert.equal(afterAdd.find((c) => c.id === "desk-career")?.scene.projects[0].worktrees[0].terminals.length, 1);
  const bgTerms = afterAdd.find((c) => c.id === "desk-tacit")!.scene.projects[0].worktrees[0].terminals;
  assert.equal(bgTerms.length, 2);
  assert.equal(bgTerms[1].id, "worker-1");
  assert.equal("ptyId" in bgTerms[1], false);
  assert.ok(afterAdd.find((c) => c.id === "desk-tacit")!.scene.connections?.["conn-1"]);

  // Patching background terminal updates sessionId & initialPromptSent cleanly
  useCanvasRegistryStore.getState().patchBackgroundTerminal(
    "desk-tacit",
    "proj-desk-tacit",
    "wt-desk-tacit",
    "worker-1",
    (t) => ({ ...t, sessionId: "sess-xyz", initialPromptSent: true }),
  );
  const patched = useCanvasRegistryStore.getState().canvases.find((c) => c.id === "desk-tacit")!
    .scene.projects[0].worktrees[0].terminals[1];
  assert.equal(patched.sessionId, "sess-xyz");
  assert.equal(patched.initialPromptSent, true);

  // Syncing worktrees on background canvas adds the new isolated worktree cleanly
  useCanvasRegistryStore.getState().syncBackgroundWorktrees("desk-tacit", "/repo/tacit", [
    { path: "/repo/tacit", branch: "main", isPrimary: true },
    { path: "/repo/tacit/.worktrees/reviewer-1", branch: "feynest/reviewer-1", isPrimary: false },
  ]);
  const bgWorktrees = useCanvasRegistryStore.getState().canvases.find((c) => c.id === "desk-tacit")!
    .scene.projects[0].worktrees;
  assert.equal(bgWorktrees.length, 2);
  assert.equal(bgWorktrees[1].path, "/repo/tacit/.worktrees/reviewer-1");

  // Removing background terminal strips the terminal and its connection
  const removed = useCanvasRegistryStore.getState().removeTerminalFromBackgroundCanvas("desk-tacit", "worker-1");
  assert.equal(removed, true);
  const afterRemove = useCanvasRegistryStore.getState().canvases.find((c) => c.id === "desk-tacit")!;
  assert.equal(afterRemove.scene.projects[0].worktrees[0].terminals.length, 1);
  assert.equal(afterRemove.scene.connections?.["conn-1"], undefined);
});

test("authenticated workspace reads cannot impersonate another workdesk or read its notes/tasks", async () => {
  const server = new ApiServer({
    wireStatePath: "/tmp/nonexistent-bg-audit-wire-state.json",
    taskStore: { get: (desk: string, id: string) => desk === "own" && id === "own-task" ? { id, workdesk: desk, kind: "work", status: "todo" } : null },
  } as any) as any;
  const reads: string[] = [];
  server.taskTerminal = async (id: string) => id === "caller" ? { id, workdesk: "own", manager: true } : null;
  server.agentState = () => null;
  server.execRenderer = async (code: string) => {
    reads.push(code);
    if (code.startsWith("window.__tcApi.listWorkspaceNodes(")) {
      const [caller] = JSON.parse(`[${code.slice("window.__tcApi.listWorkspaceNodes(".length, -1)}]`);
      return [{ id: caller === "caller" ? "own-terminal" : "foreign-terminal", kind: "terminal" }];
    }
    if (code.startsWith("window.__tcApi.getNodeState(")) {
      const [, id, desk] = JSON.parse(`[${code.slice("window.__tcApi.getNodeState(".length, -1)}]`);
      return desk === "own" && id === "own-note" ? { id, kind: "note" } : null;
    }
    throw new Error(`Unexpected renderer call ${code}`);
  };
  const nodes = await server.route("GET", "/workspace/nodes", new URL("http://localhost/workspace/nodes?for=foreign&all=1"), null, "caller");
  assert.equal(nodes[0].id, "own-terminal");
  assert.equal(await server.workspaceNodeState("note", "foreign-note", "caller"), null);
  assert.equal((await server.workspaceNodeState("note", "own-note", "caller")).id, "own-note");
  assert.equal(await server.workspaceNodeState("task", "foreign-task", "caller"), null);
  for (const kind of ["note", "task", "terminal", "browser"]) {
    await assert.rejects(server.workspaceNodeState(kind, "anything", "deleted"), (err: any) => err.status === 403);
  }
  await assert.rejects(server.workspaceSummary("deleted"), (err: any) => err.status === 403);
  assert.ok(reads.filter((r) => r.includes("getNodeState")).every((r) => r.endsWith(', "own")')));
});


test("isolated provisioning succeeds when a branch is literally named feynest", async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-branch-collision-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  try {
    git("init", "-b", "feynest");
    const tree = git("mktree");
    const commit = git("-c", "user.name=Audit", "-c", "user.email=audit@example.test", "commit-tree", tree, "-m", "fixture");
    git("update-ref", "refs/heads/feynest", commit);
    const server = new ApiServer({ wireStatePath: path.join(repo, "missing-wire-state.json") } as any) as any;
    server.projectHolding = async () => repo;
    server.getCurrentBranch = async () => "feynest";
    server.showWorktrees = async () => {};
    const result = await server.provisionIsolatedWorktree(repo, repo, "Runtime reviewer", "own");
    assert.match(result.branch, /^feynest-worker-/);
    assert.equal(git("-C", result.worktreePath, "branch", "--show-current"), result.branch);
    assert.equal(git("branch", "--show-current"), "feynest");
    git("worktree", "remove", "--force", result.worktreePath);
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
});

test("merge verification refuses a worktree outside the caller's workdesk before running Git or commands", async () => {
  const server = new ApiServer({ wireStatePath: "/tmp/bg-verify-scope-missing.json" } as any) as any;
  server.requireKnownWorkdesk = async () => ({ workdesk: "own" });
  let checked = false;
  server.projectHolding = async (folder: string, desk: string) => {
    assert.equal(folder, "/foreign/.worktrees/worker");
    assert.equal(desk, "own");
    checked = true;
    throw Object.assign(new Error("Not a folder on your workdesk"), { status: 400 });
  };
  await assert.rejects(server.worktreeVerifyMerge({ repoPath: "/foreign", worktreePath: "/foreign/.worktrees/worker", verifyCommand: "exit 0" }, "caller"), (err: any) => err.status === 400);
  assert.equal(checked, true);
});
