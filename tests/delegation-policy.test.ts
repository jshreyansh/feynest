import test from "node:test";
import assert from "node:assert/strict";
import { launchPolicy, requireActor, requireOwnedNode, type DelegationTerminal } from "../electron/delegation-policy.ts";

const root: DelegationTerminal = { id: "root", type: "codex", here: true, manager: false, workdesk: "desk", worktree: "/repo", origin: "user" };
const child: DelegationTerminal = { ...root, id: "child", origin: "agent", openedBy: "root", delegationRootId: "root", delegationDepth: 1 };
const nodes = new Map([[root.id, root], [child.id, child]]);
const lookup = async (id: string) => nodes.get(id) ?? null;
const denied = (code: string) => (err: { status?: number; code?: string }) => err.status === 403 && err.code === code;

test("a user-started root launches coding workers with explicit attenuated policy", async () => {
  for (const type of ["claude", "codex", "antigravity", "opencode"]) {
    assert.deepEqual(await launchPolicy(root, type, lookup), { delegationRootId: "root", delegationDepth: 1, autoApprove: false });
  }
  assert.equal((await launchPolicy({ ...root, autoApprove: true }, "codex", lookup)).autoApprove, true);
  assert.equal((await launchPolicy({ ...root, autoApprove: true }, "claude", lookup)).autoApprove, false);
});

test("workers, shell and lazygit require a bounded approved launch", async () => {
  await assert.rejects(launchPolicy(child, "codex", lookup), denied("spawn_approval_required"));
  for (const type of ["shell", "lazygit"]) await assert.rejects(launchPolicy(root, type, lookup), denied("spawn_approval_required"));
  const granted = await launchPolicy(child, "codex", lookup, true);
  assert.equal(granted.delegationDepth, 2);
  const grandchild = { ...child, id: "grandchild", openedBy: "child", ...granted };
  await assert.rejects(launchPolicy(grandchild, "codex", lookup), denied("spawn_approval_required"));
  assert.equal((await launchPolicy(root, "shell", lookup, true)).autoApprove, false);
});

test("orphan, legacy unknown ancestry, cycles and cross-workdesk parents never become roots", async () => {
  await assert.rejects(launchPolicy(child, "codex", async () => null, true), denied("orphaned_worker"));
  await assert.rejects(launchPolicy({ ...root, origin: "agent" }, "codex", lookup, true), denied("orphaned_worker"));
  await assert.rejects(launchPolicy(child, "codex", async () => child), denied("invalid_lineage"));
  await assert.rejects(launchPolicy(child, "codex", async () => ({ ...root, workdesk: "elsewhere" })), denied("orphaned_worker"));
  await assert.rejects(launchPolicy({ ...root, workdesk: "" }, "codex", lookup), denied("workdesk_not_open"));
  // Background workdesk root (here: false, valid workdesk) CAN spawn workers on its own workdesk.
  const bgGranted = await launchPolicy({ ...root, here: false }, "codex", lookup);
  assert.deepEqual(bgGranted, { delegationRootId: "root", delegationDepth: 1, autoApprove: false });
  // Approved child on the same background workdesk can also expand.
  const bgNodes = new Map<string, DelegationTerminal>([
    ["root", { ...root, here: false }],
    ["child", { ...child, here: false }],
  ]);
  const bgChildGranted = await launchPolicy({ ...child, here: false }, "codex", async (id) => bgNodes.get(id) ?? null, true);
  assert.equal(bgChildGranted.delegationDepth, 2);
});

test("folder scope is checked on approved launches too; manager keeps workdesk folder authority", async () => {
  await launchPolicy(root, "codex", lookup, false, "/repo/sub");
  await assert.rejects(launchPolicy(root, "codex", lookup, true, "/other"), denied("folder_not_permitted"));
  await assert.rejects(launchPolicy(root, "codex", lookup, false, "/repo-other"), denied("folder_not_permitted"));
  await launchPolicy({ ...root, manager: true }, "codex", lookup, false, "/other");
  await assert.rejects(launchPolicy({ ...root, manager: true }, "shell", lookup), denied("spawn_approval_required"));
});

test("identity, ownership, and wire-independent self endpoints are distinct checks", () => {
  for (const caller of [null, "another"]) assert.throws(() => requireActor(caller, "root"), denied("actor_mismatch"));
  requireActor("root", "root");
  requireOwnedNode("root", { id: "child", startedBy: "terminal:root" });
  requireOwnedNode("root", { id: "root", startedBy: "user" }, true);
  for (const startedBy of ["user", "agent", "terminal:manager", undefined]) assert.throws(() => requireOwnedNode("root", { id: "target", startedBy }), denied("not_owner"));
});
