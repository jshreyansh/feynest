import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { MainWindowOpenTracker } from "../electron/window-open-state";
import { startCodexDriver, type SpawnedChild } from "../electron/manager-chat/drivers";
import { evaluateAcpPermission, ACP_FULL_ACCESS_ID } from "../electron/manager-chat/acp-policy";
import type { ChatEvent } from "../shared/chat-events";

test("MainWindowOpenTracker ignores subframe & same-document navigations (v0.66.0 Full Access regression)", () => {
  const transitions: boolean[] = [];
  let alive = true;
  const tracker = new MainWindowOpenTracker({ onChange: (open) => transitions.push(open) });

  assert.equal(tracker.isOpen(), false);
  tracker.attachWindow(() => alive);
  assert.equal(tracker.isOpen(), false);

  // Initial main-frame load completes -> window becomes open.
  assert.equal(tracker.onDidStartNavigation({ isMainFrame: true, isSameDocument: false }), false);
  assert.equal(tracker.onDidFinishLoad(), true);
  assert.equal(tracker.isOpen(), true);
  assert.deepEqual(transitions, [true]);

  // Subframe navigation (iframe/PDF/webview) MUST NOT mark window closed.
  assert.equal(tracker.onDidStartNavigation({ isMainFrame: false, isSameDocument: false }), false);
  assert.equal(tracker.isOpen(), true);

  // Same-document hash/history navigation MUST NOT mark window closed.
  assert.equal(tracker.onDidStartNavigation({ isMainFrame: true, isSameDocument: true }), false);
  assert.equal(tracker.isOpen(), true);
  assert.deepEqual(transitions, [true]);

  // ACP Full Access stays enabled while window is open.
  const verdictOpen = evaluateAcpPermission({
    mode: ACP_FULL_ACCESS_ID,
    toolCall: { name: "Shell" },
    toolName: "Shell",
    input: { command: "git status" },
    alwaysAllowed: new Set(),
    workspaceRoots: ["/repo"],
    cwd: "/repo",
    windowOpen: tracker.isOpen(),
  });
  assert.equal(verdictOpen.decision, "allow");
  assert.equal(verdictOpen.reason, "full-access");

  // Real main-frame reload marks window closed until did-finish-load fires.
  assert.equal(tracker.onDidStartNavigation({ isMainFrame: true, isSameDocument: false }), true);
  assert.equal(tracker.isOpen(), false);
  assert.deepEqual(transitions, [true, false]);

  // Reload completes -> open again.
  assert.equal(tracker.onDidFinishLoad(), true);
  assert.equal(tracker.isOpen(), true);
  assert.deepEqual(transitions, [true, false, true]);

  // Renderer crash marks closed immediately.
  assert.equal(tracker.onRenderProcessGone(), true);
  assert.equal(tracker.isOpen(), false);
  assert.deepEqual(transitions, [true, false, true, false]);

  // Recovery reload restores open.
  assert.equal(tracker.onDidFinishLoad(), true);
  assert.equal(tracker.isOpen(), true);

  // Window closed/disposed marks closed permanently until next attachWindow + did-finish-load.
  alive = false;
  assert.equal(tracker.onWindowClosed(), true);
  assert.equal(tracker.isOpen(), false);
  assert.equal(tracker.onDidFinishLoad(), false);
  assert.equal(tracker.isOpen(), false);
});

test("electron/main.ts never wires did-start-loading to window-closed state", () => {
  const mainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf8");
  assert.equal(
    mainSrc.includes('on("did-start-loading"'),
    false,
    "main.ts must not use webContents did-start-loading (fires on subframes without did-finish-load)",
  );
  assert.equal(
    mainSrc.includes("mainWindowOpenTracker.onDidStartNavigation"),
    true,
    "main.ts must track main-frame cross-document navigations via MainWindowOpenTracker",
  );
  assert.equal(
    mainSrc.includes("mainWindowOpenTracker.onRenderProcessGone"),
    true,
    "main.ts must mark window closed on render-process-gone",
  );
  assert.equal(
    mainSrc.includes("mainWindowOpenTracker.onDidFinishLoad"),
    true,
    "main.ts must mark window open on did-finish-load",
  );
});

test("Codex driver caps dangerFullAccess sandboxPolicy to workspaceWrite when window is closed", async () => {
  const writes: Array<Record<string, unknown>> = [];
  const events: ChatEvent[] = [];
  let windowOpen = true;

  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  stdin.on("data", (chunk) => {
    for (const line of chunk.toString().split("\n")) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line) as Record<string, unknown>;
      writes.push(msg);
      if (msg.method === "initialize") {
        stdout.write(`${JSON.stringify({ id: msg.id, result: { capabilities: {} } })}\n`);
      } else if (msg.method === "model/list") {
        stdout.write(`${JSON.stringify({ id: msg.id, result: { data: [{ id: "gpt-5", displayName: "GPT-5" }] } })}\n`);
      } else if (msg.method === "thread/start") {
        stdout.write(`${JSON.stringify({ id: msg.id, result: { thread: { id: "thr-1" }, model: "gpt-5" } })}\n`);
      } else if (msg.method === "turn/start") {
        stdout.write(`${JSON.stringify({ id: msg.id, result: { turn: { id: "turn-1" } } })}\n`);
      }
    }
  });
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    killed: false,
    kill: () => {
      child.killed = true;
      return true;
    },
  }) as unknown as SpawnedChild;

  const driver = startCodexDriver({
    agent: "codex",
    command: "codex",
    bridgeArgs: [],
    cwd: "/repo",
    env: {},
    spawn: () => child,
    emit: (ev) => events.push(ev),
    isWindowOpen: () => windowOpen,
  });

  // Wait for initialize + thread/start, then pick Full access while open.
  await new Promise((r) => setTimeout(r, 40));
  driver.configure({ mode: "full-access" });

  // Close window before turn/start -> must force approvalPolicy: "on-request" AND cap sandboxPolicy!
  windowOpen = false;
  driver.send("run check", []);
  await new Promise((r) => setTimeout(r, 40));

  const turnReq = writes.find((m) => m.method === "turn/start");
  assert.ok(turnReq, "expected turn/start RPC");
  const params = turnReq.params as Record<string, unknown>;
  assert.equal(params.approvalPolicy, "on-request");
  assert.deepEqual(params.sandboxPolicy, { type: "workspaceWrite" });

  driver.stop();
});
