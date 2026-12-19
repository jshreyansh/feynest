import test from "node:test";
import assert from "node:assert/strict";
import type { TerminalData, WorktreeData } from "../src/types";
import {
  foldedFolderLiveCount,
  partitionQuietWorktrees,
  worktreeHasLiveChat,
} from "../src/toolbar/worktreeQuietModel";

function term(type: TerminalData["type"], stashed = false): TerminalData {
  return {
    id: `t-${type}-${stashed ? "s" : "l"}`,
    title: type,
    type,
    minimized: false,
    focused: false,
    ptyId: null,
    status: "idle",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    tags: [],
    stashed,
  };
}

function wt(name: string, terminals: TerminalData[] = []): WorktreeData {
  return {
    id: `wt-${name}`,
    name,
    path: `/repo/${name}`,
    terminals,
  };
}

test("foldedFolderLiveCount returns live count only when folder is folded and has live chats", () => {
  assert.equal(foldedFolderLiveCount(true, 3), null);
  assert.equal(foldedFolderLiveCount(false, 0), null);
  assert.equal(foldedFolderLiveCount(false, -1), null);
  assert.equal(foldedFolderLiveCount(false, 1), 1);
  assert.equal(foldedFolderLiveCount(false, 4), 4);
});

test("worktreeHasLiveChat counts non-stashed agent terminals and ignores plain shells or stashed chats", () => {
  assert.equal(worktreeHasLiveChat(wt("empty", [])), false);
  assert.equal(worktreeHasLiveChat(wt("shell-only", [term("shell")])), false);
  assert.equal(worktreeHasLiveChat(wt("stashed-claude", [term("claude", true)])), false);
  assert.equal(worktreeHasLiveChat(wt("live-claude", [term("claude")])), true);
  assert.equal(worktreeHasLiveChat(wt("live-codex", [term("shell"), term("codex")])), true);
});

test("partitionQuietWorktrees keeps worktrees with live chats or changes active and folds the rest as idle", () => {
  const wLive = wt("feat/artifacts", [term("claude")]);
  const wChanged = wt("feynest", []);
  const wShellIdle = wt("cm/engine", [term("shell")]);
  const wEmptyIdle = wt("cm/eval", []);

  const { active, idle } = partitionQuietWorktrees(
    [wLive, wChanged, wShellIdle, wEmptyIdle],
    new Set(["/repo/feynest"]),
  );

  assert.deepEqual(
    active.map((w) => w.name),
    ["feat/artifacts", "feynest"],
  );
  assert.deepEqual(
    idle.map((w) => w.name),
    ["cm/engine", "cm/eval"],
  );
});
