import test from "node:test";
import assert from "node:assert/strict";
import { managerCandidates } from "../src/actions/managerSeat.ts";
import type { ProjectData } from "../src/types/index.ts";

const terminal = (id: string, type: string, extra: Record<string, unknown> = {}) =>
  ({ id, type, title: type, x: 0, y: 0, width: 600, height: 400, status: "idle", tags: [], ...extra }) as never;

const projects = [
  {
    id: "p1",
    name: "harbor-notes",
    path: "/w/harbor-notes",
    worktrees: [
      {
        id: "w1",
        name: "main",
        path: "/w/harbor-notes",
        terminals: [
          terminal("a", "claude", { customTitle: "Login bug (mine)", agentName: "Claude 1" }),
          terminal("b", "codex", { customTitle: "Codex: export fix" }),
          terminal("c", "opencode", { agentName: "Tighter changelog wording" }),
          terminal("d", "shell"),
          terminal("e", "claude", { stashed: true }),
          terminal("m", "claude"),
        ],
      },
    ],
  },
  { id: "p2", name: "site", path: "/w/site", worktrees: [{ id: "w2", name: "", path: "/w/site", terminals: [terminal("f", "claude", { customTitle: "Landing copy" })] }] },
] as unknown as ProjectData[];

test("a renamed agent's row says its folder, not its name (T-87)", () => {
  const out = managerCandidates(projects, "m");
  assert.deepEqual(
    out.map((c) => [c.id, c.where]),
    [
      ["a", "harbor-notes · main"],
      ["b", "harbor-notes · main"],
      ["c", "harbor-notes · main"],
      ["f", "site"],
    ],
  );
  // Shells, stashed tiles and the manager itself aren't candidates.
  assert.ok(!out.some((c) => ["d", "e", "m"].includes(c.id)));
});
