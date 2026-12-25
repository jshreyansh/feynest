import test from "node:test";
import assert from "node:assert/strict";
import { buildAgyCloudPtyLaunch } from "../electron/cloud-sessions/agy-cloud-launch";

test("Antigravity cloud launch uses remote-agent PTY mode without local MCP", () => {
  const launch = buildAgyCloudPtyLaunch({});
  assert.deepEqual(launch.args, ["--remote-agent"]); assert.deepEqual(launch.env, {});
  assert.ok(!JSON.stringify(launch).includes("127.0.0.1"));
});
test("Antigravity project and interactive prompt are distinct argv entries", () => {
  const launch = buildAgyCloudPtyLaunch({ projectRef: "projects/example", prompt: "fix 'quoted' bug" });
  assert.deepEqual(launch.args, ["--remote-agent", "--project", "projects/example", "--prompt-interactive", "fix 'quoted' bug"]);
  assert.ok(!launch.args.includes("--print")); assert.ok(!launch.args.includes("-c"));
});
