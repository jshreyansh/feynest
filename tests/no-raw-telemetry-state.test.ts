import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

for (const file of [
  "src/tasks/useAgents.ts",
  "src/workdesk/workdeskModel.ts",
  "src/components/CompletionGlow.tsx",
  "src/App.tsx",
  "electron/notch-island/notch-aggregator.ts",
  "src/toolbar/chat/useJobBar.ts",
  "src/toolbar/chat/useChatWork.ts",
  "src/toolbar/chat/chatWorkModel.ts",
  "src/toolbar/chat/Activity.tsx",
  "src/toolbar/chat/TaskTray.tsx",
  "src/toolbar/LiveSessions.tsx",
]) {
  test(`${file} does not derive state from raw telemetry or terminal status`, () => {
    const source = readFileSync(file, "utf8");
    assert.doesNotMatch(source, /\.(?:turn_state|derived_status|task_status)\b/);
    assert.doesNotMatch(source, /(?:terminal|resolvedTerminal|snap)\.status\s*(?:===|!==|\?)/);
    assert.doesNotMatch(source, /\bderiveTerminalState\s*\(/);
  });
}
