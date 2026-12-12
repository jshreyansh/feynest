import test from "node:test";
import assert from "node:assert/strict";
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

test("adapter allowlist and agent instructions expose canvas guidance tools", () => {
  assert.ok(FEYNEST_CANVAS_TOOLS.includes("focus_node"));
  assert.ok(FEYNEST_CANVAS_TOOLS.includes("present_tour"));
  assert.match(FEYNEST_PLACE, /focus_node/);
  assert.match(FEYNEST_PLACE, /present_tour/);
  assert.match(FEYNEST_PLACE, /arrange_nodes/);
  assert.match(FEYNEST_PLACE, /group_in_section/);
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
