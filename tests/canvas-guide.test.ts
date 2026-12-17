import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  computeArrangedPositions,
  computeSectionBounds,
  parseFeynestLink,
  searchCanvasNotes,
  type ArrangeItem,
} from "../shared/canvas-guide.ts";
import { FEYNEST_CANVAS_TOOLS } from "../shared/agent-adapters.ts";
import { acpToolName } from "../shared/chat-stream-acp.ts";
import { FEYNEST_PLACE } from "../shared/memory.ts";
import { canvasTool } from "../src/toolbar/chat/threadMessages.ts";
import { translateBoardElements } from "../src/board/boardModel.ts";
import type { BoardElement } from "../src/types/board.ts";
import { ApiServer } from "../electron/api-server.ts";
import { listBridgeTools } from "../feynest-bridge/src/list-tools.ts";

function overlaps(a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

test("parseFeynestLink accepts focus/open/note jump links and rejects unsafe URLs", () => {
  assert.deepEqual(parseFeynestLink("feynest://focus/k-mxjfb0a0-1-v2kr"), {
    action: "focus",
    id: "k-mxjfb0a0-1-v2kr",
  });
  assert.deepEqual(parseFeynestLink("feynest://open/k-123?kind=note"), {
    action: "open",
    id: "k-123",
    kind: "note",
  });
  assert.deepEqual(parseFeynestLink("feynest://note/k-abc"), {
    action: "open",
    id: "k-abc",
    kind: "note",
  });
  assert.deepEqual(parseFeynestLink("feynest://focus/term%3A1796666?kind=terminal"), {
    action: "focus",
    id: "term:1796666",
    kind: "terminal",
  });

  assert.equal(parseFeynestLink("https://example.com"), null);
  assert.equal(parseFeynestLink("javascript:alert(1)"), null);
  assert.equal(parseFeynestLink("feynest://delete/k-123"), null);
  assert.equal(parseFeynestLink("feynest://focus/../etc/passwd"), null);
  assert.equal(parseFeynestLink("feynest://focus/"), null);
});

test("computeArrangedPositions produces non-overlapping layouts for row, column, grid, and cluster", () => {
  const messy: ArrangeItem[] = [
    { id: "n1", kind: "note", x: 100, y: 120, w: 200, h: 180 },
    { id: "t1", kind: "terminal", x: 110, y: 130, w: 460, h: 660 },
    { id: "n2", kind: "note", x: 140, y: 110, w: 200, h: 180 },
    { id: "b1", kind: "browser", x: 120, y: 140, w: 800, h: 600 },
  ];

  for (const layout of ["row", "column", "grid", "cluster"] as const) {
    const placed = computeArrangedPositions(messy, { layout, origin: { x: 0, y: 0 }, gap: 40 });
    assert.equal(placed.length, messy.length);
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        assert.equal(
          overlaps(placed[i], placed[j]),
          false,
          `${layout}: ${placed[i].id} overlapped ${placed[j].id}`,
        );
      }
    }
  }

  // Cluster places terminals on the top row, browsers on the second, notes on the third.
  const clustered = computeArrangedPositions(messy, { layout: "cluster", origin: { x: 0, y: 0 }, gap: 40 });
  const t1 = clustered.find((p) => p.id === "t1")!;
  const b1 = clustered.find((p) => p.id === "b1")!;
  const n1 = clustered.find((p) => p.id === "n1")!;
  const n2 = clustered.find((p) => p.id === "n2")!;
  assert.ok(t1.y < b1.y && b1.y < n1.y);
  assert.equal(n1.y, n2.y);
});

test("computeSectionBounds encloses all rects with padding and header clearance", () => {
  const box = computeSectionBounds(
    [
      { x: 100, y: 200, w: 200, h: 180 },
      { x: 350, y: 220, w: 200, h: 180 },
    ],
    50,
  );
  assert.ok(box.x <= 50);
  assert.ok(box.y <= 120);
  assert.ok(box.x + box.w >= 600);
  assert.ok(box.y + box.h >= 450);
});

test("searchCanvasNotes matches multi-word queries across title and body with snippets", () => {
  const notes = [
    { id: "k-1", title: "Step B Blueprint", text: "# Step B Blueprint\nPer-folder settings and t3.json scripts" },
    { id: "k-2", title: "Voice Mode Notes", text: "# Voice Mode Notes\nSmart Turn v3 + Talker-Reasoner latency plan" },
  ];
  const hits = searchCanvasNotes(notes, "blueprint t3.json");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, "k-1");
  assert.match(hits[0].snippet, /t3\.json/i);

  assert.equal(searchCanvasNotes(notes, "   ").length, 0);
  assert.equal(searchCanvasNotes(notes, "nonexistent").length, 0);
});

test("canvasTool maps note, focus, tour, arrange, and group MCP calls into rich chat cards", () => {
  const noteCard = canvasTool(
    "mcp__feynest__spawn_note",
    { body: "# Step B Blueprint\nDetails" },
    JSON.stringify({ ok: true, id: "k-step-b", title: "Step B Blueprint" }),
  );
  assert.deepEqual(noteCard, {
    kind: "note",
    title: "Step B Blueprint",
    id: "k-step-b",
    targetId: "k-step-b",
    asked: false,
  });

  const focusCard = canvasTool(
    "mcp__feynest__focus_node",
    { id: "k-step-b", callout: "Right here" },
    JSON.stringify({ ok: true, id: "k-step-b", title: "Step B Blueprint", mode: "canvas" }),
  );
  assert.equal(focusCard?.kind, "focus");
  assert.equal(focusCard?.targetId, "k-step-b");

  const tourCard = canvasTool(
    "mcp__feynest__present_tour",
    { title: "Architecture Tour", stops: [{ id: "k-1" }, { id: "k-2" }] },
    JSON.stringify({ ok: true, tourId: "tour-1", title: "Architecture Tour", count: 2 }),
  );
  assert.equal(tourCard?.kind, "tour");
  assert.equal(tourCard?.title, "Architecture Tour (2 stops)");

  const arrangeCard = canvasTool(
    "mcp__feynest__arrange_nodes",
    { layout: "cluster" },
    JSON.stringify({ ok: true, opId: "org-1", moved: 4, layout: "cluster" }),
  );
  assert.equal(arrangeCard?.kind, "arrange");
  assert.equal(arrangeCard?.id, "org-1");

  const groupCard = canvasTool(
    "mcp__feynest__group_in_section",
    { ids: ["k-1"], title: "Planning" },
    JSON.stringify({ ok: true, opId: "org-2", sectionId: "s-1", title: "Planning", grouped: 1 }),
  );
  assert.equal(groupCard?.kind, "group");
  assert.equal(groupCard?.id, "org-2");
  assert.equal(groupCard?.targetId, "s-1");
});

test("adapter allowlist and agent instructions expose canvas guidance and note tools", () => {
  assert.ok(FEYNEST_CANVAS_TOOLS.includes("focus_node"));
  assert.ok(FEYNEST_CANVAS_TOOLS.includes("present_tour"));
  assert.ok(FEYNEST_CANVAS_TOOLS.includes("arrange_nodes"));
  assert.ok(FEYNEST_CANVAS_TOOLS.includes("group_in_section"));
  assert.ok(FEYNEST_CANVAS_TOOLS.includes("spawn_note"));
  assert.ok(FEYNEST_CANVAS_TOOLS.includes("update_note"));
  assert.match(FEYNEST_PLACE, /focus_node/);
  assert.match(FEYNEST_PLACE, /present_tour/);
  assert.match(FEYNEST_PLACE, /arrange_nodes/);
  assert.match(FEYNEST_PLACE, /group_in_section/);
  assert.match(FEYNEST_PLACE, /spawn_note/);
  assert.match(FEYNEST_PLACE, /update_note/);
});

test("acpToolName and canvasTool generalize across Antigravity, OpenCode, and generic ACP MCP formats", () => {
  assert.equal(
    acpToolName("call_mcp_tool", "other", { ServerName: "feynest", ToolName: "focus_node", Arguments: { id: "k-1" } }),
    "mcp__feynest__focus_node",
  );
  assert.equal(acpToolName("feynest/present_tour", "other", {}), "mcp__feynest__present_tour");
  assert.equal(acpToolName("feynest:arrange_nodes", "other", {}), "mcp__feynest__arrange_nodes");
  assert.equal(acpToolName("feynest.group_in_section", "other", {}), "mcp__feynest__group_in_section");
  assert.equal(
    acpToolName("execute", "execute", { code: "await tools.feynest.focus_node({ id: 'k-1' })" }),
    "mcp__feynest__focus_node",
  );

  // Antigravity call_mcp_tool wraps tool args inside Arguments
  const agyTourCard = canvasTool(
    "mcp__feynest__present_tour",
    {
      ServerName: "feynest",
      ToolName: "present_tour",
      Arguments: { title: "Antigravity Tour", stops: [{ id: "k-1" }, { id: "k-2" }] },
    },
    JSON.stringify({ ok: true, tourId: "tour-agy", title: "Antigravity Tour", count: 2 }),
  );
  assert.equal(agyTourCard?.kind, "tour");
  assert.equal(agyTourCard?.title, "Antigravity Tour (2 stops)");
  assert.equal(agyTourCard?.targetId, "k-1");
});

test("translateBoardElements moves multi-level nested frame/section descendants and rigid arrow waypoints", () => {
  const author = { kind: "agent" as const, agent: "claude", name: "Claude" };
  const elements: BoardElement[] = [
    { id: "f-1", type: "frame", title: "Diagram", color: "clay", x: 100, y: 200, w: 600, h: 400, author },
    { id: "s-sub", type: "section", title: "Group A", color: "slate", parent: "f-1", x: 120, y: 240, w: 400, h: 250, author },
    { id: "b-1", type: "shape", shape: "rect", color: "blue", fill: "soft", dash: false, corners: "round", text: "Step 1", parent: "s-sub", x: 140, y: 280, w: 120, h: 60, author },
    { id: "b-2", type: "shape", shape: "rect", color: "blue", fill: "soft", dash: false, corners: "round", text: "Step 2", parent: "s-sub", x: 320, y: 280, w: 120, h: 60, author },
    {
      id: "a-1",
      type: "arrow",
      color: "slate",
      a: { ref: "b-1" },
      b: { ref: "b-2" },
      via: {
        points: [{ x: 260, y: 310 }, { x: 290, y: 310 }, { x: 320, y: 310 }],
        label: { x: 290, y: 295 },
        from: { x: 140, y: 280, w: 120, h: 60 },
        to: { x: 320, y: 280, w: 120, h: 60 },
      },
      author,
    },
    { id: "k-other", type: "sticky", color: "amber", text: "Untouched", x: 900, y: 900, w: 200, h: 180, author: { kind: "you" } },
  ];

  const moved = translateBoardElements(elements, new Map([["f-1", { dx: 1000, dy: -500 }]]));
  const byId = new Map(moved.map((e) => [e.id, e]));

  assert.equal((byId.get("f-1") as { x: number; y: number }).x, 1100);
  assert.equal((byId.get("f-1") as { x: number; y: number }).y, -300);
  assert.equal((byId.get("s-sub") as { x: number; y: number }).x, 1120);
  assert.equal((byId.get("b-1") as { x: number; y: number }).x, 1140);
  assert.equal((byId.get("b-1") as { x: number; y: number }).y, -220);
  assert.equal((byId.get("b-2") as { x: number; y: number }).x, 1320);
  const arrowVia = (byId.get("a-1") as Extract<BoardElement, { type: "arrow" }>).via!;
  assert.deepEqual(arrowVia.points, [{ x: 1260, y: -190 }, { x: 1290, y: -190 }, { x: 1320, y: -190 }]);
  assert.deepEqual(arrowVia.label, { x: 1290, y: -205 });
  assert.equal(arrowVia.from.x, 1140);
  assert.equal(arrowVia.to.x, 1320);
  assert.equal((byId.get("k-other") as { x: number; y: number }).x, 900);
});

test("bridge tool descriptions reflect open canvas/browser/wait/journal tools vs manager-only orchestration tools", async () => {
  const byName = new Map((await listBridgeTools()).map((t) => [t.name, t]));
  for (const openTool of [
    "spawn_note",
    "update_note",
    "arrange_nodes",
    "group_in_section",
    "list_browser_profiles",
    "wait_for_nodes",
    "log_activity",
    "close_node",
  ]) {
    const desc = `${byName.get(openTool)?.title ?? ""} ${byName.get(openTool)?.description ?? ""}`;
    assert.doesNotMatch(desc, /manager only|Only the workdesk manager/i, `${openTool} should be open to any agent`);
  }
  const spawnBrowserTool = byName.get("spawn_browser");
  assert.doesNotMatch(spawnBrowserTool?.title ?? "", /manager only/i);
  assert.match(spawnBrowserTool?.description ?? "", /Open to any agent/i);
  assert.match(spawnBrowserTool?.description ?? "", /connectTo \(workdesk manager only\)/i);

  for (const mgrTool of ["spawn_terminal", "connect_nodes", "send_prompt_to_node"]) {
    const desc = `${byName.get(mgrTool)?.title ?? ""} ${byName.get(mgrTool)?.description ?? ""}`;
    assert.match(desc, /own|scoped/i, `${mgrTool} should describe scoped ownership`);
  }
});

test("non-manager agents on the open workdesk can use open canvas/browser/wait/journal/self-close tools, while manager-only boundaries hold", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-canvas-open-"));
  let here = true;
  const calls: string[] = [];
  const loggedEvents: unknown[] = [];
  const recordedDecisions: unknown[] = [];
  const appendedNodeEvents: Array<[string, string]> = [];
  const api = new ApiServer({
    getWindow: () => null,
    wireStatePath: path.join(dir, "wire-state.json"),
    workerCaps: { terminals: 8, browsers: 4 },
    nodeEvents: {
      cursor: () => "c-0",
      append: (node: string, kind: string) => { appendedNodeEvents.push([node, kind]); },
      wait: async () => ({ events: [], cursor: "c-0", timed_out: true, expired: false }),
    },
    telemetryService: {
      getTerminalSnapshot: () => ({ provider: "claude", session_id: "s-1" }),
      getSnapshot: () => null,
    },
    harnessOf: () => "claude",
    runs: { current: () => null },
    webReads: { provenance: () => ({ tainted: false }) },
    memoryStore: {
      write: (_scope: string, _place: unknown, entry: unknown) => {
        loggedEvents.push(entry);
        return { action: "add", name: "activity-test", filePath: "/tmp/activity-test.md" };
      },
    },
    recordDecision: (entry: unknown) => { recordedDecisions.push(entry); },
  } as unknown as ConstructorParameters<typeof ApiServer>[0]);
  t.after(() => {
    api.stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Stub execRenderer so we exercise the real ApiServer authorization gates without a live Electron window.
  (api as unknown as { execRenderer: (script: string) => Promise<unknown> }).execRenderer = async (script: string) => {
    calls.push(script);
    if (script.includes("workdeskManager(")) return { here, manager: "Manager 1" };
    if (script.includes("isWorkspaceManager(")) return false;
    if (script.includes("getActiveCanvasId(")) return "canvas-1";
    if (script.includes("countManagerWorkers(")) return { terminals: 0, browsers: 0 };
    if (script.includes("listAgentBrowserProfiles(")) return { profiles: [{ id: "guest", name: "Guest" }] };
    if (script.includes("spawnBrowser(")) return { ok: true, id: "b-new" };
    if (script.includes("findPromptTarget(\"worker-1\")")) return { kind: "terminal", id: "worker-1", startedBy: "user" };
    if (script.includes("findPromptTarget(\"b-1\")")) return { kind: "browser", id: "b-1", startedBy: "terminal:mgr-1" };
    if (script.includes("findPromptTarget(\"b-own\")")) return { kind: "browser", id: "b-own", startedBy: "terminal:worker-1" };
    if (script.includes("findPromptTarget(\"b-mgr\")")) return { kind: "browser", id: "b-mgr", startedBy: "terminal:mgr-1" };
    if (script.includes("findPromptTarget(\"b-user\")")) return { kind: "browser", id: "b-user", startedBy: "user" };
    if (script.includes("closeNode(")) return { ok: true };
    return { ok: true };
  };

  const internal = api as unknown as {
    spawnNote: (id: string, body: unknown) => Promise<unknown>;
    updateNote: (id: string, body: unknown) => Promise<unknown>;
    arrangeNodes: (id: string, body: unknown) => Promise<unknown>;
    groupInSection: (id: string, body: unknown) => Promise<unknown>;
    listBrowserProfiles: (id: string) => Promise<unknown>;
    waitForNodesFor: (id: string, body: unknown) => Promise<unknown>;
    logActivity: (id: string, body: unknown) => Promise<unknown>;
    spawnBrowser: (id: string, body: unknown) => Promise<unknown>;
    closeNodeFor: (id: string, body: unknown) => Promise<unknown>;
    connectNodes: (id: string, body: unknown) => Promise<unknown>;
  };

  // Non-manager on the open workdesk succeeds for canvas, notes, browser profiles, wait, activity, self-browser, and self-owned close.
  assert.deepEqual(await internal.spawnNote("worker-1", { body: "# Plan\nHello" }), { ok: true });
  assert.deepEqual(await internal.updateNote("worker-1", { id: "k-1", body: "Updated" }), { ok: true });
  assert.deepEqual(await internal.arrangeNodes("worker-1", { layout: "grid" }), { ok: true });
  assert.deepEqual(await internal.groupInSection("worker-1", { ids: ["k-1"], title: "Notes" }), { ok: true });
  assert.deepEqual(await internal.listBrowserProfiles("worker-1"), { profiles: [{ id: "guest", name: "Guest" }] });
  assert.deepEqual(await internal.waitForNodesFor("worker-1", { timeout_s: 0 }), {
    events: [],
    cursor: "c-0",
    timed_out: true,
    expired: false,
  });
  assert.deepEqual(await internal.logActivity("worker-1", { event: "checked preview", detail: "all green" }), {
    ok: true,
    filePath: "/tmp/activity-test.md",
  });
  assert.equal(loggedEvents.length, 1);
  assert.equal((loggedEvents[0] as { author?: string }).author, "terminal:worker-1");
  assert.equal(recordedDecisions.length, 1);

  assert.deepEqual(await internal.spawnBrowser("worker-1", { url: "https://example.com" }), { ok: true, id: "b-new" });
  assert.deepEqual(
    await internal.spawnBrowser("worker-1", {
      url: "https://example.com",
      connectTo: { kind: "terminal", id: "worker-1" },
    }),
    { ok: true, id: "b-new" },
  );
  // Self-target connectTo is normalized away so spawnBrowser wires terminal -> browser via wireSpawnedBrowser.
  const spawnCall = calls.filter((c) => c.includes("spawnBrowser(")).at(-1) ?? "";
  assert.doesNotMatch(spawnCall, /"connectTo":/);

  // Non-manager wiring a spawned browser to another node is still refused.
  await assert.rejects(
    () => internal.spawnBrowser("worker-1", { url: "https://example.com", connectTo: { kind: "terminal", id: "other-agent" } }),
    (err: { status?: number; message?: string }) => err.status === 403 && /Only the workdesk manager/.test(err.message ?? ""),
  );

  // Non-manager can close its own browser, but not another agent's or the user's.
  assert.deepEqual(await internal.closeNodeFor("worker-1", { kind: "browser", id: "b-own" }), {
    ok: true,
    kind: "browser",
    id: "b-own",
  });
  assert.ok(appendedNodeEvents.some(([node, kind]) => node === "browser:b-own" && kind === "closed"));
  await assert.rejects(
    () => internal.closeNodeFor("worker-1", { kind: "browser", id: "b-mgr" }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === "not_owner",
  );
  await assert.rejects(
    () => internal.closeNodeFor("worker-1", { kind: "browser", id: "b-user" }),
    (err: { status?: number; code?: string }) => err.status === 403 && err.code === "user_node",
  );

  // Cross-tree wiring remains forbidden on the open workdesk.
  await assert.rejects(
    () => internal.connectNodes("worker-1", { source: { kind: "terminal", id: "worker-1" }, target: { kind: "browser", id: "b-1" } }),
    (err: { status?: number; message?: string }) => err.status === 403 && /agent that started/.test(err.message ?? ""),
  );

  // Off-workdesk agent is still refused with 403 for every open tool.
  here = false;
  for (const call of [
    () => internal.spawnNote("worker-1", { body: "Hi" }),
    () => internal.updateNote("worker-1", { id: "k-1", body: "Hi" }),
    () => internal.arrangeNodes("worker-1", { layout: "grid" }),
    () => internal.groupInSection("worker-1", { ids: ["k-1"], title: "Notes" }),
    () => internal.listBrowserProfiles("worker-1"),
    () => internal.waitForNodesFor("worker-1", { timeout_s: 0 }),
    () => internal.logActivity("worker-1", { event: "hi" }),
    () => internal.spawnBrowser("worker-1", { url: "https://example.com" }),
    () => internal.closeNodeFor("worker-1", { kind: "browser", id: "b-own" }),
  ]) {
    await assert.rejects(
      call,
      (err: { status?: number; message?: string }) => err.status === 403 && /workdesk isn't open/i.test(err.message ?? ""),
    );
  }
});
