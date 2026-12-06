import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ApiServer } from "../electron/api-server.ts";

// A manager usually runs as a chat, with no PTY. What's sent to it over a
// wire, or for a task, goes into the chat instead of failing "isn't running".

function server(t: { after: (fn: () => void) => void }, opts: { steers?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-chat-"));
  const chats = new Set(["mgr"]);
  const sent: Array<{ id: string; text: string }> = [];
  const prompts: Array<{ targetTerminalId: string; by: string }> = [];
  const spoken: string[] = [];
  const snaps = new Map<string, { turn_state?: string; last_session_event_at?: string }>();
  const w = { refuse: false };
  const s = new ApiServer({
    getWindow: () => null,
    wireStatePath: path.join(dir, "wire-state.json"),
    telemetryService: { getTerminalSnapshot: (id: string) => snaps.get(id) ?? null, axiomWorkers: () => [] },
    tasks: { spokenTo: (id: string) => spoken.push(id) },
    recordAgentPrompt: (p: { targetTerminalId: string; by: string }) => prompts.push(p),
    chat: {
      running: (id: string) => chats.has(id),
      send: (id: string, text: string) => (w.refuse ? false : (sent.push({ id, text }), true)),
      steers: () => opts.steers === true,
    },
  } as unknown as ConstructorParameters<typeof ApiServer>[0]);
  t.after(() => {
    s.stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const asks = (s as unknown as { wireAsks: { register: (a: object) => void; active: Map<string, { id: string }> } }).wireAsks;
  const ask = (id: string) => asks.register({ id, askerId: "w1", askerTitle: "Worker", targetId: "mgr", targetTitle: "Manager", question: "Which?", cwd: dir, at: 0 });
  return { s, sent, prompts, spoken, snaps, chats, w, asks, ask };
}

const toMgr = { terminalId: "mgr", ptyId: null, terminalType: "claude", worktreePath: "/p", text: "hi", from: "terminal:w1" };

test("over a wire, a message to a chat goes into the chat", async (t) => {
  const x = server(t);
  assert.deepEqual(await x.s.deliverAlongWire(toMgr), { ok: true });
  assert.deepEqual(x.sent, [{ id: "mgr", text: "hi" }]);
  assert.equal(x.prompts[0].targetTerminalId, "mgr", "recorded as an agent's prompt, as typed ones are");
  assert.deepEqual(x.spoken, ["mgr"], "about no task of the manager's own");
  // Busy: the chat queues it behind its turn, and says so.
  x.snaps.set("mgr", { turn_state: "in_turn", last_session_event_at: new Date().toISOString() });
  assert.deepEqual(await x.s.deliverAlongWire(toMgr), { ok: true, queued: true, waiting: 1 });
  // Not taking messages (compacting): said, not lost silently.
  x.w.refuse = true;
  const refused = await x.s.deliverAlongWire(toMgr);
  assert.equal(refused.ok, false);
  assert.match(refused.detail ?? "", /compacting/);
});

test("a terminal that's neither a chat nor has a PTY still isn't running", async (t) => {
  const x = server(t);
  const r = await x.s.deliverAlongWire({ ...toMgr, terminalId: "gone" });
  assert.deepEqual(r, { ok: false, detail: "that terminal isn't running" });
  assert.deepEqual(x.sent, []);
});

test("for a task: a chat gets it; untagged, it's about no task of its own", async (t) => {
  const x = server(t);
  const mgr = { id: "mgr", name: "Manager", type: "claude", workdesk: "w", worktree: "/p", running: true, agent: true, manager: true, here: true, ptyId: null };
  assert.deepEqual(await x.s.deliverForTask(mgr, "[Feynest] T-1 is Done", ""), { status: "delivered" });
  assert.deepEqual(x.spoken, ["mgr"]);
  await x.s.deliverForTask(mgr, "brief", "brief|w|t|r");
  assert.deepEqual(x.spoken, ["mgr"], "a tagged one is about its task");
  assert.equal(x.sent.length, 2);
});

test("a question to an idle chat is answered by the turn it starts", async (t) => {
  const x = server(t);
  x.ask("q1");
  await x.s.deliverAlongWire({ ...toMgr, askId: "q1" });
  assert.equal(x.asks.active.get("mgr")?.id, "q1");
});

test("a question to a busy chat is answered by the turn after the one it's in", async (t) => {
  const x = server(t);
  x.snaps.set("mgr", { turn_state: "in_turn", last_session_event_at: new Date().toISOString() });
  x.ask("q1");
  await x.s.deliverAlongWire({ ...toMgr, askId: "q1" });
  assert.equal(x.asks.active.get("mgr"), undefined, "the turn now running isn't its answer");
  (x.s as unknown as { windowReady: boolean }).windowReady = true;
  x.s.onTerminalSnapshot("mgr", { turn_state: "in_turn" });
  x.s.onTerminalSnapshot("mgr", { turn_state: "turn_complete" });
  for (let i = 0; i < 20; i++) await Promise.resolve();
  assert.equal(x.asks.active.get("mgr")?.id, "q1");
});

test("a chat that steers (Codex) takes a question into the turn it's in", async (t) => {
  const x = server(t, { steers: true });
  x.snaps.set("mgr", { turn_state: "in_turn", last_session_event_at: new Date().toISOString() });
  x.ask("q1");
  await x.s.deliverAlongWire({ ...toMgr, askId: "q1" });
  assert.equal(x.asks.active.get("mgr")?.id, "q1");
});
