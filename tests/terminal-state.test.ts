import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  getTerminalHeaderContextLabel,
  getTerminalDisplayTitle,
  normalizeTerminalCustomTitle,
  withToggledTerminalStarred,
  withUpdatedTerminalCustomTitle,
  withUpdatedTerminalType,
} from "../src/stores/terminalState.ts";
import type { TerminalData } from "../src/types/index.ts";

test("withUpdatedTerminalType preserves the existing span", () => {
  const terminal: TerminalData = {
    id: "terminal-1",
    title: "Terminal",
    type: "shell",
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    span: { cols: 1, rows: 1 },
  };

  const updated = withUpdatedTerminalType(terminal, "codex");

  assert.equal(updated.type, "codex");
  assert.deepEqual(updated.span, { cols: 1, rows: 1 });
});

test("normalizeTerminalCustomTitle trims input and clears blank values", () => {
  assert.equal(normalizeTerminalCustomTitle("  fix-auth  "), "fix-auth");
  assert.equal(normalizeTerminalCustomTitle("fix\n\n auth"), "fix auth");
  assert.equal(normalizeTerminalCustomTitle("   "), undefined);
});

test("withUpdatedTerminalCustomTitle stores a marker without replacing the base title", () => {
  const terminal: TerminalData = {
    id: "terminal-1",
    title: "Terminal",
    type: "shell",
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    span: { cols: 1, rows: 1 },
  };

  const updated = withUpdatedTerminalCustomTitle(terminal, "  fix-auth  ");

  assert.equal(updated.title, "Terminal");
  assert.equal(updated.customTitle, "fix-auth");
});

test("getTerminalDisplayTitle includes the custom marker when present", () => {
  const terminal: TerminalData = {
    id: "terminal-1",
    title: "Terminal",
    customTitle: "fix-auth",
    type: "shell",
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    span: { cols: 1, rows: 1 },
  };

  assert.equal(getTerminalDisplayTitle(terminal), "fix-auth · Terminal");
});

test("getTerminalHeaderContextLabel prefers the worktree branch label", () => {
  assert.equal(
    getTerminalHeaderContextLabel("feature/memory-layer", "codex"),
    "feature/memory-layer",
  );
});

test("getTerminalHeaderContextLabel falls back to the terminal title when no worktree label exists", () => {
  assert.equal(getTerminalHeaderContextLabel("", "Terminal"), "Terminal");
  assert.equal(getTerminalHeaderContextLabel("   ", "Codex"), "Codex");
});

test("TerminalTile keeps the worktree branch label bounded and hides it on narrow tiles", async () => {
  const terminal: TerminalData = {
    id: "terminal-1",
    title: "Terminal",
    type: "shell",
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    span: { cols: 1, rows: 1 },
  };

  Object.assign(globalThis, {
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
  });

  const { TerminalTile } = await import("../src/terminal/TerminalTile.tsx");
  const { useTerminalRuntimeStore } = await import(
    "../src/terminal/terminalRuntimeStore.ts"
  );

  useTerminalRuntimeStore.setState({
    terminals: {
      [terminal.id]: {
        copiedNonce: 0,
        mode: "parked",
        previewText: "",
        telemetry: null,
      },
    },
  });

  const html = renderToStaticMarkup(
    createElement(TerminalTile, {
      lodMode: "parked",
      projectId: "project-1",
      worktreeId: "worktree-1",
      worktreeName: "feature/very-long-branch-name",
      worktreePath: "/tmp/project-1-feature",
      terminal,
      gridX: 0,
      gridY: 0,
      width: 640,
      height: 480,
    }),
  );

  const match = html.match(
    /class="([^"]+)"[^>]*title="feature\/very-long-branch-name">feature\/very-long-branch-name<\/span>/,
  );

  assert.ok(match);
  assert.match(match[1], /\bmin-w-0\b/);
  assert.match(match[1], /\btruncate\b/);
  assert.match(match[1], /@max-\[480px\]:hidden/);
  assert.doesNotMatch(match[1], /\bshrink-0\b/);
});

test("TerminalTile keeps full-screen, menu and close controls visible without hover", async () => {
  const terminal: TerminalData = {
    id: "terminal-1",
    title: "Terminal",
    type: "shell",
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    span: { cols: 1, rows: 1 },
  };

  Object.assign(globalThis, {
    localStorage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
  });

  const { TerminalTile } = await import("../src/terminal/TerminalTile.tsx");
  const { useTerminalRuntimeStore } = await import(
    "../src/terminal/terminalRuntimeStore.ts"
  );

  useTerminalRuntimeStore.setState({
    terminals: {
      [terminal.id]: {
        copiedNonce: 0,
        mode: "parked",
        previewText: "",
        telemetry: null,
      },
    },
  });

  const html = renderToStaticMarkup(
    createElement(TerminalTile, {
      lodMode: "parked",
      projectId: "project-1",
      worktreeId: "worktree-1",
      worktreeName: "main",
      worktreePath: "/tmp/project-1-main",
      terminal,
      width: 640,
      height: 480,
    }),
  );

  assert.equal((html.match(/data-visible="always"/g) ?? []).length, 3);
  assert.match(html, /data-tile-fullscreen/);
  assert.match(html, /data-tile-menu/);
  assert.match(html, /data-tile-close/);
});

test("withToggledTerminalStarred flips the terminal star state", () => {
  const terminal: TerminalData = {
    id: "terminal-1",
    title: "Codex",
    type: "codex",
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    span: { cols: 1, rows: 1 },
    starred: false,
  };

  const starred = withToggledTerminalStarred(terminal);
  assert.equal(starred.starred, true);

  const unstarred = withToggledTerminalStarred(starred);
  assert.equal(unstarred.starred, false);
});

test("⌘]/⌘[ cycle through starred tiles whenever any exist, and through all tiles otherwise (T-90)", async () => {
  const { selectTerminalCycleList, stepTerminalCycleIndex } = await import(
    "../src/utils/terminalCycleOrder.ts"
  );
  const all = [
    { projectId: "p1", worktreeId: "w1", terminalId: "t1" },
    { projectId: "p1", worktreeId: "w1", terminalId: "t2" },
    { projectId: "p1", worktreeId: "w1", terminalId: "t3" },
  ];
  const starred = [all[0], all[2]];

  // When any tiles are starred, cycle only through starred tiles.
  const withStarred = selectTerminalCycleList(all, starred);
  assert.deepEqual(withStarred.map((t) => t.terminalId), ["t1", "t3"]);
  assert.equal(stepTerminalCycleIndex(withStarred.length, -1, "next"), 0);
  assert.equal(stepTerminalCycleIndex(withStarred.length, 0, "next"), 1);
  assert.equal(stepTerminalCycleIndex(withStarred.length, 1, "next"), 0);
  assert.equal(stepTerminalCycleIndex(withStarred.length, 0, "prev"), 1);
  assert.equal(stepTerminalCycleIndex(withStarred.length, -1, "prev"), 1);

  // When none are starred, fall back to all tiles.
  const withoutStarred = selectTerminalCycleList(all, []);
  assert.deepEqual(withoutStarred.map((t) => t.terminalId), ["t1", "t2", "t3"]);
});
