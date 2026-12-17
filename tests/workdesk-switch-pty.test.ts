import test from "node:test";
import assert from "node:assert/strict";
import { knownTerminalIdsInState } from "../electron/state-persistence.ts";

test("knownTerminalIdsInState collects terminals across active, background, and stashed workdesks", () => {
  const state = {
    workspace: {
      activeCanvasId: "desk-b",
      canvases: [
        {
          id: "desk-a",
          scene: {
            projects: [
              {
                id: "p1",
                worktrees: [
                  { id: "w1", terminals: [{ id: "worker-claude" }, { id: "worker-codex" }] },
                ],
              },
            ],
            stashedTerminals: [{ id: "stashed-1" }],
          },
        },
        {
          id: "desk-b",
          scene: {
            projects: [
              {
                id: "p2",
                worktrees: [
                  { id: "w2", terminals: [{ id: "active-term" }] },
                ],
              },
            ],
          },
        },
      ],
    },
  };

  const known = knownTerminalIdsInState(state);
  assert.equal(known.has("worker-claude"), true);
  assert.equal(known.has("worker-codex"), true);
  assert.equal(known.has("stashed-1"), true);
  assert.equal(known.has("active-term"), true);
  assert.equal(known.has("deleted-orphan"), false);
});
