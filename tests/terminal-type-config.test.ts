import test from "node:test";
import assert from "node:assert/strict";
import { TERMINAL_TYPE_CONFIG } from "../src/terminal/terminalTypeConfig.ts";
import { listAgentAdapters } from "../shared/agent-adapters.ts";

// A tile's chip reads its type's label; one missing showed the bare type,
// "antigravity", on Antigravity tiles (T-92).
test("every agent Feynest can launch has a label and colour for its tile", () => {
  for (const adapter of listAgentAdapters()) {
    const config = TERMINAL_TYPE_CONFIG[adapter.id];
    assert.ok(config, `${adapter.id} has no tile config`);
    assert.ok(config.label && config.label !== adapter.id, `${adapter.id} has no label of its own`);
    assert.ok(config.color, `${adapter.id} has no colour`);
  }
  assert.equal(TERMINAL_TYPE_CONFIG.antigravity?.label, "Antigravity");
});
