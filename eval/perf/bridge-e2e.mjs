#!/usr/bin/env node
// Agents' Feynest tools through the native connector, end to end.
//
//   env -u FEYNEST_PORT_FILE -u FEYNEST_SOCKET -u FEYNEST_TERMINAL_ID -u FEYNEST_TERMINAL_TOKEN \
//     -u CLAUDECODE node eval/perf/bridge-e2e.mjs
//
// An isolated dev Feynest (eval/perf/harness.mjs) with three fake `claude`
// terminals. The fake starts the MCP server from its --mcp-config exactly as
// Claude Code does, so this checks what an agent really gets:
//   - the server it's handed is the native connector, not Electron as Node;
//   - the handshake and the full tool list come through it;
//   - tool calls act as the right terminal: the manager's succeed, a worker's
//     manager-only call is refused, a prompt reaches a worker, memory is saved;
//   - closing a terminal ends its connector, and quitting Feynest ends them all;
//   - what each costs in memory, against the Node bridge (FEYNEST_BRIDGE_NODE=1).
import fs from "node:fs";
import path from "node:path";
import { createHarness, processes, footprintMb, checks, wait, until } from "./harness.mjs";

const h = createHarness("bridge");
const { check, list, failed } = checks();
const results = { checks: list };
const connectorRe = /feynest-bridge\/(dist\/)?feynest-mcp$/;
const nodeBridgeRe = /feynest-bridge\/(dist\/)?feynest-bridge\.js$/;

async function ptyOf(id) {
  return until(`${id}'s terminal process`, async () => {
    const s = await h.api("GET", `/terminal/${id}/status`).catch(() => null);
    return s?.ptyId ?? s?.terminal?.ptyId ?? null;
  }, 30_000);
}
async function type(id, text) {
  const ptyId = await ptyOf(id);
  await h.ui(`window.feynest.terminal.input(${ptyId}, ${JSON.stringify(`${text}\r`)})`);
}
async function toolResult(id, tool, after) {
  return until(`${id}'s ${tool} result`, () => h.fakeLog(id).find((e, i) => i >= after && e.event === "mcp" && e.tool === tool) ?? null, 30_000);
}

/** Memory of the MCP server processes the fakes started. */
function serverMemory(ids) {
  return ids.map((id) => {
    const pid = h.fakeMcp(id)?.serverPid;
    const ps = processes(/./).find((p) => p.pid === pid);
    return { id, pid, rssMb: ps ? +ps.rssMb.toFixed(1) : null, footprintMb: pid ? footprintMb(pid) : null, command: ps?.command ?? null };
  });
}

try {
  h.makeRepo();
  await h.launch("setup");
  const cwd = await h.addFolder();
  const mgr = await h.newTerminal(cwd);
  const w1 = await h.newTerminal(cwd);
  const w2 = await h.newTerminal(cwd);
  const ids = [mgr, w1, w2];
  await h.ui(`window.__tcApi.setWorkspaceManager(${JSON.stringify(mgr)})`);
  await h.saved(ids);

  // 1. Every agent got the connector, and a full handshake through it.
  await until("every agent's MCP handshake", () => ids.every((id) => h.fakeMcp(id)), 60_000);
  for (const id of ids) {
    const m = h.fakeMcp(id);
    check(`${id}: handed the native connector`, connectorRe.test(m.command) && m.args.length === 0, m.command);
    check(`${id}: handshake through it`, m.serverInfo?.name === "feynest" && !m.initError, m.serverInfo);
    check(`${id}: full tool list`, m.tools.length >= 40 && ["list_nodes", "remember", "recall", "browser_snapshot", "send_prompt_to_node"].every((t) => m.tools.includes(t)), m.tools.length);
  }
  check("no agent got Electron running the Node bridge", processes(nodeBridgeRe).filter((p) => p.command.includes(h.RUN) || p.command.includes("feynest-cm")).length === 0);

  // 2. Calls act as the right terminal.
  let mark = h.fakeLog(mgr).length;
  await type(mgr, `mcp:list_nodes {}`);
  const nodes = await toolResult(mgr, "list_nodes", mark);
  check("the manager's list_nodes works", !nodes.isError && ids.every((id) => nodes.text.includes(id)), `${nodes.text.length} chars`);

  mark = h.fakeLog(w1).length;
  const w2Before = h.fakeLog(w2).length;
  await type(w1, `mcp:send_prompt_to_node ${JSON.stringify({ id: w2, prompt: "not from the manager" })}`);
  const refused = await toolResult(w1, "send_prompt_to_node", mark);
  await wait(1500);
  check("a worker's manager-only call is refused", (refused.isError || /manager/i.test(refused.text)) && !h.fakeLog(w2).slice(w2Before).some((e) => e.text?.includes("not from the manager")), refused.text.slice(0, 160));

  mark = h.fakeLog(w2).length;
  await type(mgr, `mcp:send_prompt_to_node ${JSON.stringify({ id: w2, prompt: "hello from the manager" })}`);
  await until("the prompt typed into the worker", () => h.fakeLog(w2).slice(mark).some((e) => e.event === "typed" && e.text.includes("hello from the manager")), 30_000);
  check("the manager's prompt reached the worker", true);

  mark = h.fakeLog(w1).length;
  await type(w1, `mcp:remember ${JSON.stringify({ name: "connector-e2e", description: "set by the bridge e2e", body: "The connector carried this note.", scope: "folder" })}`);
  const saved = await toolResult(w1, "remember", mark);
  check("a worker saves a memory note", !saved.isError && /"ok": true/.test(saved.text), saved.text.slice(0, 60));
  mark = h.fakeLog(w2).length;
  await type(w2, `mcp:recall ${JSON.stringify({ query: "connector carried this note" })}`);
  const recalled = await toolResult(w2, "recall", mark);
  check("another worker recalls it", !recalled.isError && recalled.text.includes("connector-e2e"), `${recalled.text.length} chars`);

  // 3. What it costs.
  results.connector = serverMemory(ids);
  console.log("connector memory:", JSON.stringify(results.connector));

  // 4. Closing a terminal ends its connector.
  const w2Server = h.fakeMcp(w2).serverPid;
  await h.api("DELETE", `/terminal/${w2}`);
  await h.ui(`window.__tcApi.closeNode?.({ kind: "terminal", id: ${JSON.stringify(w2)} })`).catch(() => null);
  const gone = await until("the closed terminal's connector to exit", () => !processes(/./).some((p) => p.pid === w2Server), 20_000).catch(() => false);
  check("closing a terminal ends its connector", gone);

  // 5. Quitting Feynest ends the rest.
  const left = [mgr, w1].map((id) => h.fakeMcp(id).serverPid);
  await h.stop();
  await wait(2000);
  const orphans = processes(/./).filter((p) => left.includes(p.pid));
  check("quitting Feynest leaves no connector behind", orphans.length === 0, orphans);

  // 6. The same agents on the Node bridge, for comparison.
  for (const id of [mgr, w1]) fs.rmSync(path.join(h.fake, `mcp-${id}.json`), { force: true });
  await h.launch("node-bridge", { FEYNEST_BRIDGE_NODE: "1" });
  await until("the restored agents' handshakes", () => [mgr, w1].every((id) => h.fakeMcp(id)), 90_000);
  for (const id of [mgr, w1]) check(`${id} with FEYNEST_BRIDGE_NODE=1: the Node bridge`, !connectorRe.test(h.fakeMcp(id).command) && h.fakeMcp(id).args.some((a) => nodeBridgeRe.test(a)), h.fakeMcp(id).command);
  await wait(3000);
  results.nodeBridge = serverMemory([mgr, w1]);
  console.log("node bridge memory:", JSON.stringify(results.nodeBridge));
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error));
} finally {
  await h.stop();
  fs.writeFileSync(path.join(h.RUN, "results.json"), JSON.stringify(results, null, 2));
  console.log(`\n${list.length - failed().length}/${list.length} checks passed. Results: ${path.join(h.RUN, "results.json")}`);
  process.exit(failed().length ? 1 : 0);
}
