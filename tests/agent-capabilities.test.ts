import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  capabilityKeyFor,
  defaultCapabilitiesFor,
  executionControlSupport,
  resolveLaunchSurface,
  sanitizeNewAgentMode,
} from "../shared/agent-capabilities";
import { AgentCapabilitiesCache } from "../electron/agent-capabilities-cache";
import { buildCloudRequest, isClaudeCloudLinked } from "../src/stores/cloudExecutionStore";
import { createInitialCloudExecution } from "../shared/execution-target";

function tmp(t: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-caps-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("AgentCapabilitiesCache falls back to defaults and persists live ACP/CLI discoveries", (t) => {
  const dir = tmp(t);
  const file = path.join(dir, "agent-capabilities.json");
  const cache = new AgentCapabilitiesCache(file);

  const coldCodex = cache.get("codex");
  assert.equal(coldCodex.source, "default");
  assert.ok(coldCodex.models.length > 0);

  const customKey = capabilityKeyFor("custom", "my-acp-agent");
  assert.equal(customKey, "custom:my-acp-agent");
  const seen: string[] = [];
  cache.onChange((snap) => seen.push(snap.agentKey));

  cache.record(
    customKey,
    [{ id: "acp-pro", label: "ACP Pro", efforts: ["low", "high"], defaultEffort: "high", isDefault: true }],
    [{ id: "plan", label: "Plan" }],
  );
  cache.record(
    "codex",
    [{ id: "gpt-5.4-codex", label: "GPT-5.4 Codex", efforts: ["medium", "high"], isDefault: true }],
    [],
  );

  assert.deepEqual(seen, ["custom:my-acp-agent", "codex"]);

  // Reload from disk and confirm durability across restarts.
  const reloaded = new AgentCapabilitiesCache(file);
  const codex = reloaded.get("codex");
  assert.equal(codex.source, "live");
  assert.equal(codex.models[0].id, "gpt-5.4-codex");
  const custom = reloaded.get(customKey);
  assert.equal(custom.source, "live");
  assert.equal(custom.models[0].id, "acp-pro");
  assert.equal(custom.modes[0].id, "plan");
  assert.ok("custom:my-acp-agent" in reloaded.list());
});

test("executionControlSupport cleanly separates live vs launch controls by target", () => {
  assert.deepEqual(executionControlSupport("codex", "local"), {
    model: "live",
    effort: "live",
    mode: "live",
    images: true,
  });
  const codexCloud = executionControlSupport("codex", "vendor_cloud");
  assert.equal(codexCloud.model, "live");
  assert.equal(codexCloud.effort, "live");
  assert.equal(codexCloud.mode, "none");
  assert.equal(codexCloud.images, true);

  const claudeCloud = executionControlSupport("claude", "vendor_cloud");
  assert.equal(claudeCloud.model, "launch");
  assert.equal(claudeCloud.effort, "launch");
  assert.equal(claudeCloud.mode, "none");

  const agyCloud = executionControlSupport("antigravity", "vendor_cloud");
  assert.equal(agyCloud.model, "launch");
  assert.equal(agyCloud.effort, "launch");
  assert.equal(agyCloud.mode, "launch");
});

test("resolveLaunchSurface respects Auto/Chat/Terminal while keeping manager workers in Terminal", () => {
  assert.equal(sanitizeNewAgentMode("auto"), "auto");
  assert.equal(sanitizeNewAgentMode("chat"), "chat");
  assert.equal(sanitizeNewAgentMode("terminal"), "terminal");
  assert.equal(sanitizeNewAgentMode("invalid"), "auto");

  // User-launched local agent follows preference.
  assert.equal(
    resolveLaunchSurface({ agent: "claude", origin: "user", preference: "chat", inCloud: false, supportsChat: true, supportsTerminal: true }),
    "chat",
  );
  assert.equal(
    resolveLaunchSurface({ agent: "claude", origin: "user", preference: "auto", inCloud: false, supportsChat: true, supportsTerminal: true }),
    "terminal",
  );
  // Manager-spawned local workers always stay in Terminal even when user prefers Chat.
  assert.equal(
    resolveLaunchSurface({ agent: "claude", origin: "agent", preference: "chat", inCloud: false, supportsChat: true, supportsTerminal: true }),
    "terminal",
  );
  // ACP-only custom agents always open in Chat.
  assert.equal(
    resolveLaunchSurface({ agent: "custom", origin: "user", preference: "terminal", inCloud: false, supportsChat: true, supportsTerminal: false }),
    "chat",
  );
  // Cloud agents respect vendor surface capability.
  assert.equal(
    resolveLaunchSurface({ agent: "codex", origin: "user", preference: "terminal", inCloud: true, supportsChat: true, supportsTerminal: true }),
    "chat",
  );
  assert.equal(
    resolveLaunchSurface({ agent: "antigravity", origin: "user", preference: "chat", inCloud: true, supportsChat: true, supportsTerminal: true }),
    "terminal",
  );
  assert.equal(
    resolveLaunchSurface({ agent: "claude", origin: "user", preference: "chat", inCloud: true, supportsChat: true, supportsTerminal: true }),
    "terminal",
  );
});

test("buildCloudRequest forwards optional model, effort, and mode and isClaudeCloudLinked checks session ID", () => {
  const req = buildCloudRequest("claude", "/repo", {
    prompt: "ship it",
    model: "opus",
    effort: "high",
    useLocalBundle: true,
  });
  assert.equal(req.model, "opus");
  assert.equal(req.effort, "high");
  assert.equal(req.useLocalBundle, true);

  const defaultReq = buildCloudRequest("claude", "/repo", { prompt: "ship it", model: "default" });
  assert.equal(defaultReq.model, undefined);

  const unlinked = createInitialCloudExecution("t-1", { provider: "claude", cwd: "/repo", prompt: "hi" });
  assert.equal(isClaudeCloudLinked(unlinked), false);
  const linked = structuredClone(unlinked);
  if (linked.location.kind === "vendor_cloud") linked.location.cloudSessionId = "session_abc";
  assert.equal(isClaudeCloudLinked(linked), true);

  assert.ok(defaultCapabilitiesFor("antigravity").modes.length > 0);
});
