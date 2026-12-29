import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { AttentionNotice, AttentionTarget } from "../shared/attention";
import type { ChatEvent } from "../shared/chat-events";
import { AttentionNotifier } from "../electron/attention-notifier";
import { evaluateAcpPermission } from "../electron/manager-chat/acp-policy";
import {
  APPROVAL_CHALLENGE_V2_DOMAIN,
  approvalChallengeV2,
  canonicalJson,
  computeActionHash,
  DurableApprovalLedger,
  makeAskId,
  parseAskId,
} from "../electron/manager-chat/approval-ledger";
import { ChatEngine } from "../electron/manager-chat/chat-engine";
import {
  startClaudeDriver,
  startCodexDriver,
  startGenericAcpDriver,
  startOpenCodeDriver,
} from "../electron/manager-chat/drivers";
import { startAntigravityDriver } from "../electron/manager-chat/antigravity-driver";

const flush = () => new Promise<void>((r) => setTimeout(r, 15));

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  written: string[] = [];
  onWrite: (line: string) => void = () => {};
  stdin = new Writable({
    write: (chunk, _enc, done) => {
      for (const line of chunk.toString().split("\n").filter(Boolean)) {
        this.written.push(line);
        this.onWrite(line);
      }
      done();
    },
  });
  kill() {
    this.emit("exit", 0, null);
    return true;
  }
  print(msg: object | string) {
    this.stdout.write(`${typeof msg === "string" ? msg : JSON.stringify(msg)}\n`);
  }
  jsonWritten(): Array<Record<string, any>> {
    return this.written.map((l) => JSON.parse(l) as Record<string, any>);
  }
}

// ── Audit 2 Bug 1: Windowless macOS Notifications + Click-to-Reopen ──────────

test("Audit 2 Bug 1: AttentionNotifier NEVER silently drops notifications when !isWindowOpen(), masks secrets, and click triggers onOpenWindow", () => {
  const state = { windowOpen: false, focused: true }; // even stale focused=true must not hide banner!
  const requested: AttentionNotice[] = [];
  const shown: Array<{ id: string; title: string; body: string; target: AttentionTarget; onClick?: () => void }> = [];
  const openedTargets: AttentionTarget[] = [];
  const badges: number[] = [];

  const notifier = new AttentionNotifier({
    isFocused: () => state.focused,
    isWindowOpen: () => state.windowOpen,
    onOpenWindow: (target) => openedTargets.push(target),
    harnessOf: (id) => (id === "t-claude" ? "claude" : id === "t-codex" ? "codex" : null),
    startedByAgent: () => false,
    requestText: (notice) => {
      requested.push(notice);
      return state.windowOpen;
    },
    show: (n) => shown.push(n),
    setBadge: (c) => badges.push(c),
  });

  // 1. Telemetry waiting_for_human while window is closed -> immediate native notification (NOT queued in pending)!
  notifier.observeTerminal(
    "t-claude",
    { pty_alive: true, turn_state: "awaiting_input" },
    [{ kind: "turn_started" }, { kind: "waiting_for_human" }],
  );
  assert.equal(requested.length, 0, "must not wait on closed renderer for text");
  assert.equal(shown.length, 1, "native macOS notification must fire immediately when window is closed");
  assert.equal(shown[0].title, "Claude needs approval");
  assert.deepEqual(shown[0].target, { kind: "terminal", terminalId: "t-claude" });
  assert.equal(notifier.badgeCount(), 1);

  // Clicking the native notification triggers onOpenWindow(target)!
  shown[0].onClick?.();
  assert.deepEqual(openedTargets, [{ kind: "terminal", terminalId: "t-claude" }]);

  // 2. Direct notifyPendingApproval masks API keys/tokens & handles distinct askIds in the same turn.
  notifier.notifyPendingApproval({
    terminalId: "t-codex",
    askId: "inst-1:codex-1",
    agent: "codex",
    toolName: "Bash",
    summary: `curl -H "Authorization: Bearer sk-ant-${"a".repeat(32)}" https://api.example.com`,
  });
  notifier.notifyPendingApproval({
    terminalId: "t-codex",
    askId: "inst-1:codex-2",
    agent: "codex",
    toolName: "Edit",
    summary: "Edit package.json",
  });
  // Duplicate askId must not spam.
  assert.equal(
    notifier.notifyPendingApproval({
      terminalId: "t-codex",
      askId: "inst-1:codex-2",
      agent: "codex",
      toolName: "Edit",
      summary: "Edit package.json",
    }),
    false,
  );
  assert.equal(shown.length, 3);
  assert.equal(shown[1].title, "Codex needs approval");
  assert.ok(!shown[1].body.includes("sk-ant-"), "secrets must be masked before reaching macOS Notification Center");
  assert.equal(notifier.badgeCount(), 2);

  // Clicking second notification also routes to onOpenWindow.
  shown[1].onClick?.();
  assert.deepEqual(openedTargets[1], { kind: "terminal", terminalId: "t-codex" });

  // Settling approval from phone clears badge cleanly.
  notifier.clearPendingApproval("t-codex", 0);
  assert.equal(notifier.badgeCount(), 1);

  // 3. Race fallback: isWindowOpen() returns true, but requestText returns false (window destroyed mid-flight).
  state.windowOpen = true;
  state.focused = false;
  const raceNotifier = new AttentionNotifier({
    isFocused: () => false,
    isWindowOpen: () => true,
    onOpenWindow: (target) => openedTargets.push(target),
    harnessOf: () => "antigravity",
    startedByAgent: () => false,
    requestText: () => false, // sendToWindow returned false!
    show: (n) => shown.push(n),
    setBadge: () => {},
  });
  raceNotifier.observeTerminal(
    "t-agy",
    { pty_alive: true, turn_state: "awaiting_input" },
    [{ kind: "turn_started" }, { kind: "waiting_for_human" }],
  );
  assert.equal(shown.length, 4, "must fall back immediately instead of silently dropping when requestText returns false");
  assert.equal(shown[3].title, "Antigravity needs approval");
});

// ── Audit 2 Bug 2: Zero Auto-Approve When Window Is Closed (All Drivers) ─────

test("Audit 2 Bug 2: evaluateAcpPermission and ACP/Antigravity/OpenCode drivers NEVER auto-approve when !isWindowOpen()", async () => {
  // Policy unit checks: overrides full-access, session-always-allow, and workspace-edit!
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t4-policy-"));
  try {
    const fileInWorkspace = path.join(tmp, "a.ts");
    for (const mode of ["full-access", "accept-edits", "auto-accept-edits", "default"]) {
      const decision = evaluateAcpPermission({
        mode,
        toolCall: { name: "write_file", kind: "edit", locations: [{ path: fileInWorkspace }] },
        toolName: "Edit",
        input: { file_path: fileInWorkspace },
        alwaysAllowed: new Set(["Edit"]),
        workspaceRoots: [tmp],
        cwd: tmp,
        windowOpen: false,
      });
      assert.equal(decision.decision, "ask", `mode=${mode} must NOT auto-approve when windowOpen=false`);
      assert.equal(decision.reason, "window-closed");
    }

    // OpenCode / Antigravity live driver test with Full access + Always allow + closed window!
    let windowOpen = true;
    const events: ChatEvent[] = [];
    const child = new FakeChild();
    const config = [
      { id: "mode", category: "mode", currentValue: "auto", options: [{ value: "auto", name: "Auto" }] },
    ];
    child.onWrite = (line) => {
      const msg = JSON.parse(line) as Record<string, any>;
      if (msg.method === "initialize") child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
      if (msg.method === "session/new") child.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-closed-1", configOptions: config } });
      if (msg.method === "session/set_config_option") child.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: config } });
    };

    const driver = startAntigravityDriver({
      command: "agy",
      bridgeArgs: [],
      cwd: tmp,
      env: {},
      sessionId: null,
      isWindowOpen: () => windowOpen,
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      emit: (e) => events.push(e),
    });
    await flush();

    // Activate Full access while open, then close the window!
    driver.configure({ mode: "full-access" });
    await flush();
    windowOpen = false;

    const beforeWrites = child.written.length;
    child.print({
      jsonrpc: "2.0",
      id: 901,
      method: "session/request_permission",
      params: {
        sessionId: "agy-closed-1",
        toolCall: { toolCallId: "tc-1", name: "run_command", kind: "execute", rawInput: { command: "echo hi" } },
        options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }],
      },
    });
    await flush();

    // Zero bytes written to stdin, approval_request emitted and waiting!
    assert.equal(child.written.length, beforeWrites, "ACP driver must write 0 stdin bytes when window is closed");
    assert.equal(events.filter((e) => e.kind === "approval_request").length, 1);

    // Calling configure({ mode: "full-access" }) again while closed must STILL not settle it!
    driver.configure({ mode: "full-access" });
    await flush();
    assert.equal(child.written.length, beforeWrites, "re-configuring full-access while closed must NOT auto-approve");

    // Same invariant holds for OpenCode driver.
    const ocChild = new FakeChild();
    const ocEvents: ChatEvent[] = [];
    ocChild.onWrite = (line) => {
      const msg = JSON.parse(line) as Record<string, any>;
      if (msg.method === "initialize") ocChild.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
      if (msg.method === "session/new") ocChild.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "oc-closed", configOptions: config } });
      if (msg.method === "session/set_config_option") ocChild.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: config } });
    };
    const ocDriver = startOpenCodeDriver({
      command: "opencode",
      bridgeArgs: [],
      cwd: tmp,
      env: {},
      sessionId: null,
      isWindowOpen: () => false,
      spawn: () => ocChild as unknown as ChildProcessWithoutNullStreams,
      emit: (e) => ocEvents.push(e),
    });
    await flush();
    ocDriver.configure({ mode: "full-access" });
    await flush();
    const ocBefore = ocChild.written.length;
    ocChild.print({
      jsonrpc: "2.0",
      id: 902,
      method: "session/request_permission",
      params: {
        sessionId: "oc-closed",
        toolCall: { toolCallId: "tc-oc", name: "shell", kind: "execute", rawInput: { command: "ls" } },
        options: [{ optionId: "once", kind: "allow_once" }, { optionId: "no", kind: "reject_once" }],
      },
    });
    await flush();
    assert.equal(ocChild.written.length, ocBefore, "OpenCode must write 0 stdin bytes when window is closed");
    assert.equal(ocEvents.filter((e) => e.kind === "approval_request").length, 1);

    driver.stop();
    ocDriver.stop();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Audit 2 Bug 2: Claude & Codex drivers NEVER auto-approve when !isWindowOpen(), even with alwaysAllowed or full-access", async () => {
  // 1. Claude driver: populate alwaysAllowed while open, then close window!
  let claudeWindowOpen = true;
  const claudeChild = new FakeChild();
  const claudeEvents: ChatEvent[] = [];
  const claudeDriver = startClaudeDriver({
    command: "claude",
    bridgeArgs: [],
    cwd: "/repo",
    env: {},
    sessionId: null,
    isWindowOpen: () => claudeWindowOpen,
    spawn: () => claudeChild as unknown as ChildProcessWithoutNullStreams,
    emit: (e) => claudeEvents.push(e),
  });
  await flush();

  // First ask while open -> user clicks allow_always (populates alwaysAllowed).
  claudeChild.print({
    type: "control_request",
    request_id: "c-req-1",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "npm test" } },
  });
  await flush();
  assert.equal(claudeDriver.answer("c-req-1", "allow_always"), "sent");
  await flush();

  // Now close window! Same Bash: npm test command must NOT auto-approve!
  claudeWindowOpen = false;
  const claudeWritesBefore = claudeChild.written.length;
  claudeChild.print({
    type: "control_request",
    request_id: "c-req-2",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "npm test" } },
  });
  await flush();
  assert.equal(claudeChild.written.length, claudeWritesBefore, "Claude must write 0 stdin bytes when window is closed");
  assert.ok(
    claudeEvents.some((e) => e.kind === "approval_request" && e.requestId === "c-req-2"),
    "Claude ask must remain pending for human decision",
  );

  // Configuring bypassPermissions while window is closed downgrades to default!
  claudeDriver.configure({ mode: "bypassPermissions" });
  await flush();
  const lastModeCtrl = claudeChild.jsonWritten().filter((m) => m.request?.subtype === "set_permission_mode").at(-1);
  assert.equal(lastModeCtrl?.request?.mode, "default");

  // 2. Codex driver: Full access active, then window closes!
  let codexWindowOpen = true;
  const codexChild = new FakeChild();
  const codexEvents: ChatEvent[] = [];
  codexChild.onWrite = (line) => {
    const msg = JSON.parse(line) as Record<string, any>;
    if (msg.method === "initialize") codexChild.print({ jsonrpc: "2.0", id: msg.id, result: {} });
    if (msg.method === "thread/start") codexChild.print({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "th-cx" } } });
    if (msg.method === "model/list") codexChild.print({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
    if (msg.method === "account/rateLimits/read") codexChild.print({ jsonrpc: "2.0", id: msg.id, result: {} });
  };
  const codexDriver = startCodexDriver({
    command: "codex",
    bridgeArgs: [],
    cwd: "/repo",
    env: {},
    sessionId: null,
    isWindowOpen: () => codexWindowOpen,
    spawn: () => codexChild as unknown as ChildProcessWithoutNullStreams,
    emit: (e) => codexEvents.push(e),
  });
  await flush();
  codexDriver.configure({ mode: "full-access" });
  codexWindowOpen = false;

  const codexWritesBefore = codexChild.written.length;
  codexChild.print({
    jsonrpc: "2.0",
    id: 1,
    method: "item/commandExecution/requestApproval",
    params: { itemId: "cmd-1", command: "rm -rf build" },
  });
  await flush();
  assert.equal(codexChild.written.length, codexWritesBefore, "Codex must write 0 stdin bytes when window is closed");
  assert.ok(codexEvents.some((e) => e.kind === "approval_request" && e.requestId === "codex-1"));

  // Starting a turn in full-access while closed downgrades approvalPolicy from "never" to "on-request"!
  codexDriver.send("check status");
  await flush();
  const turnStart = codexChild.jsonWritten().find((m) => m.method === "turn/start");
  assert.equal(turnStart?.params?.approvalPolicy, "on-request");

  claudeDriver.stop();
  codexDriver.stop();
});

// ── Audit 2 Bug 3: Replay-Proof askId, actionHash & feynest-allow-once-v2 ────

test("Audit 2 Bug 3: askId=instanceId:requestId + actionHash + feynest-allow-once-v2 reject recycled codex-1/acp-1 and tampered payloads", async () => {
  // Canonical JSON + actionHash invariants.
  assert.equal(canonicalJson({ b: 2, a: 1 }), canonicalJson({ a: 1, b: 2 }));
  const h1 = computeActionHash({ toolName: "Bash", input: { command: "ls", cwd: "/repo" } });
  const h2 = computeActionHash({ toolName: "Bash", input: { cwd: "/repo", command: "ls" } });
  const h3 = computeActionHash({ toolName: "Bash", input: { command: "rm -rf /", cwd: "/repo" } });
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);

  assert.deepEqual(parseAskId(makeAskId("inst-abc", "codex-1")), { instanceId: "inst-abc", requestId: "codex-1" });
  assert.equal(parseAskId("no-colon"), null);

  // feynest-allow-once-v2 challenge binds instanceId AND actionHash!
  const c1 = approvalChallengeV2({
    macId: "mac-1",
    deviceId: "dev-1",
    terminalId: "term-1",
    instanceId: "inst-A",
    requestId: "codex-1",
    actionHash: h1,
    seq: 42,
  });
  assert.ok(c1.startsWith(`${APPROVAL_CHALLENGE_V2_DOMAIN}\n`));
  const cDiffInst = approvalChallengeV2({
    macId: "mac-1",
    deviceId: "dev-1",
    terminalId: "term-1",
    instanceId: "inst-B",
    requestId: "codex-1",
    actionHash: h1,
    seq: 42,
  });
  const cDiffHash = approvalChallengeV2({
    macId: "mac-1",
    deviceId: "dev-1",
    terminalId: "term-1",
    instanceId: "inst-A",
    requestId: "codex-1",
    actionHash: h3,
    seq: 42,
  });
  assert.notEqual(c1, cDiffInst);
  assert.notEqual(c1, cDiffHash);

  // Live recycled requestId attack simulation across process restart!
  const children: FakeChild[] = [];
  const engine = new ChatEngine({
    isWindowOpen: () => false,
    spawn: () => {
      const c = new FakeChild();
      c.onWrite = (line) => {
        const msg = JSON.parse(line) as Record<string, any>;
        if (msg.method === "initialize") c.print({ jsonrpc: "2.0", id: msg.id, result: {} });
        if (msg.method === "thread/start") c.print({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "th-r" } } });
        if (msg.method === "model/list") c.print({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
        if (msg.method === "account/rateLimits/read") c.print({ jsonrpc: "2.0", id: msg.id, result: {} });
      };
      children.push(c);
      return c as unknown as ChildProcessWithoutNullStreams;
    },
    prepare: async () => ({ command: "codex", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });

  // Process A asks codex-1 ("Edit README.md").
  await engine.start({ terminalId: "t-recycle", agent: "codex", cwd: "/repo", sessionId: null });
  await flush();
  children[0].print({
    jsonrpc: "2.0",
    id: 1,
    method: "item/fileChange/requestApproval",
    params: { itemId: "f1", path: "README.md" },
  });
  await flush();

  const askA = engine.openAsks()[0];
  assert.ok(askA);
  assert.equal(askA.requestId, "codex-1");
  assert.equal(askA.askId, `${askA.instanceId}:codex-1`);

  // Process A stops and restarts as Process B -> recycles the EXACT same raw requestId "codex-1" for a dangerous Bash command!
  engine.stop("t-recycle");
  await flush();
  await engine.start({ terminalId: "t-recycle", agent: "codex", cwd: "/repo", sessionId: null });
  await flush();

  const childB = children[1];
  const writesBeforeAttack = childB.written.length;
  childB.print({
    jsonrpc: "2.0",
    id: 1,
    method: "item/commandExecution/requestApproval",
    params: { itemId: "cmd-danger", command: "rm -rf /tmp/everything" },
  });
  await flush();

  const askB = engine.openAsks()[0];
  assert.ok(askB);
  assert.equal(askB.requestId, "codex-1", "raw id recycled as codex-1");
  assert.notEqual(askB.instanceId, askA.instanceId, "new process must have distinct instanceId");
  assert.notEqual(askB.askId, askA.askId, "composite askId must differ");
  assert.notEqual(askB.actionHash, askA.actionHash, "actionHash must differ");

  // Attack 1: Stale approval carrying askA's askId -> REJECTED! Zero bytes written to Process B!
  const staleRes = engine.answerVerified({
    terminalId: "t-recycle",
    askId: askA.askId,
    decision: "allow_once",
    actionHash: askA.actionHash,
    source: "phone",
  });
  assert.equal(staleRes.ok, false);
  assert.equal(childB.written.length, writesBeforeAttack, "stale askId must write 0 bytes to Process B");

  // Attack 2: Legacy answer() carrying askA's composite askId -> REJECTED!
  const legacyStale = engine.answer("t-recycle", askA.askId, "allow_once");
  assert.equal(legacyStale.ok, false);
  assert.equal(childB.written.length, writesBeforeAttack);

  // Attack 3: Valid askB.askId with TAMPERED/wrong actionHash -> REJECTED with action_hash_mismatch!
  const tamperedRes = engine.answerVerified({
    terminalId: "t-recycle",
    askId: askB.askId,
    decision: "allow_once",
    actionHash: askA.actionHash,
    source: "phone",
  });
  assert.deepEqual(tamperedRes, { ok: false, reason: "action_hash_mismatch" });
  assert.equal(childB.written.length, writesBeforeAttack, "action_hash_mismatch must leave ask open and write 0 bytes");
  assert.equal(engine.openAsks().length, 1, "askB must still be pending after rejected tampered attempt");

  // Legitimate verified deny with matching askId + actionHash succeeds once!
  const legitRes = engine.answerVerified({
    terminalId: "t-recycle",
    askId: askB.askId,
    decision: "deny",
    actionHash: askB.actionHash,
    source: "desktop",
  });
  assert.equal(legitRes.ok, true);
  assert.equal(childB.written.length, writesBeforeAttack + 1);
  assert.equal(engine.openAsks().length, 0);

  engine.stop("t-recycle");
});

// ── Audit 2 Bug 4: Durable Single-Settlement CAS Ledger & Mac-vs-Phone Race ──

test("Audit 2 Bug 4: Durable CAS ledger persists atomically (0o600), resolves Mac-vs-phone race to 1 winner, blocks phone allow_always, and survives restart", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t4-ledger-"));
  try {
    const ledgerFile = path.join(tmpDir, "approval-ledger.json");
    const ledger = new DurableApprovalLedger({ filePath: ledgerFile, maxEntries: 15 });

    // Record pending ask while window is closed.
    const hash1 = computeActionHash({ toolName: "Bash", input: { command: "git push" } });
    const opened = ledger.recordPending({
      terminalId: "t-race",
      instanceId: "inst-race",
      requestId: "acp-1",
      kind: "approval",
      toolName: "Bash",
      input: { command: "git push" },
      actionHash: hash1,
      windowStateAtRequest: "window_closed",
    });
    assert.equal(opened.status, "opened");
    assert.equal(opened.record.askId, "inst-race:acp-1");

    // Verify 0o600 permissions on disk!
    assert.equal(fs.statSync(ledgerFile).mode & 0o777, 0o600);

    // Phone attempting allow_always is forbidden and leaves ask pending!
    const phoneAlways = ledger.settle(opened.record.askId, "allow_always", hash1, { source: "phone" });
    assert.deepEqual(phoneAlways, { ok: false, reason: "forbidden_decision" });
    assert.equal(ledger.listPending().length, 1);

    // Tampered actionHash is rejected with action_hash_mismatch and leaves ask pending!
    const badHash = ledger.settle(opened.record.askId, "allow_once", "0".repeat(64), { source: "desktop" });
    assert.equal(badHash.ok, false);
    if (!badHash.ok) assert.equal(badHash.reason, "action_hash_mismatch");
    assert.equal(ledger.listPending().length, 1);

    // Simultaneous Mac + Phone race inside ChatEngine: strictly ONE winner, 1 stdin reply!
    const child = new FakeChild();
    const pendingAlerts: Array<{ askId: string; windowOpen: boolean }> = [];
    let windowOpen = false;
    const engine = new ChatEngine({
      approvalLedger: ledger,
      isWindowOpen: () => windowOpen,
      onPendingApproval: (info) => pendingAlerts.push({ askId: info.askId, windowOpen: info.windowOpen }),
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
      onEvent: () => {},
    });

    await engine.start({ terminalId: "t-live", agent: "claude", cwd: "/repo", sessionId: null });
    await flush();

    // Emit two asks while window is closed: req-race (settled by race) and req-persist (stays pending across restart).
    child.print({
      type: "control_request",
      request_id: "req-race",
      request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "pnpm build" } },
    });
    child.print({
      type: "control_request",
      request_id: "req-persist",
      request: { subtype: "can_use_tool", tool_name: "Edit", input: { file_path: "src/app.ts" } },
    });
    await flush();

    assert.equal(pendingAlerts.length, 2);
    assert.equal(pendingAlerts[0].windowOpen, false);
    const openBefore = engine.openAsks();
    assert.equal(openBefore.length, 2);
    const raceAsk = openBefore.find((a) => a.requestId === "req-race")!;
    const persistAsk = openBefore.find((a) => a.requestId === "req-persist")!;

    // Fire simultaneous Mac and Phone settlements!
    const [resPhone, resMac] = await Promise.all([
      Promise.resolve().then(() =>
        engine.answerVerified({
          terminalId: "t-live",
          askId: raceAsk.askId,
          decision: "allow_once",
          actionHash: raceAsk.actionHash,
          source: "phone",
        }),
      ),
      Promise.resolve().then(() =>
        engine.answerVerified({
          terminalId: "t-live",
          askId: raceAsk.askId,
          decision: "deny",
          actionHash: raceAsk.actionHash,
          source: "desktop",
        }),
      ),
    ]);

    const winners = [resPhone, resMac].filter((r) => r.ok);
    const losers = [resPhone, resMac].filter((r) => !r.ok);
    assert.equal(winners.length, 1, "strictly ONE surface must win the CAS race");
    assert.equal(losers.length, 1);
    assert.equal(losers[0].ok ? "" : losers[0].reason, "already_settled");

    const stdinReplies = child
      .jsonWritten()
      .filter((m) => m.type === "control_response" && m.response?.request_id === "req-race");
    assert.equal(stdinReplies.length, 1, "exactly ONE JSON-RPC response may be written to stdin");

    // Reopen window -> only req-persist appears (req-race settled on phone is NOT a ghost card!).
    windowOpen = true;
    const openOnReopen = engine.openAsks();
    assert.deepEqual(
      openOnReopen.map((a) => a.askId),
      [persistAsk.askId],
    );

    // Bounded retention test: add 25 settled entries above maxEntries=15 -> pending asks are NEVER evicted!
    for (let i = 0; i < 25; i++) {
      const h = computeActionHash({ toolName: "Read", input: { i } });
      const rec = ledger.recordPending({
        terminalId: "t-fill",
        instanceId: "inst-fill",
        requestId: `fill-${i}`,
        kind: "approval",
        toolName: "Read",
        input: { i },
        actionHash: h,
        windowStateAtRequest: "window_open",
      });
      ledger.settle(rec.record.askId, "allow_once", h, { source: "desktop" });
    }
    assert.ok(ledger.size() <= 15, `ledger size (${ledger.size()}) must respect maxEntries=15`);
    assert.ok(
      ledger.listPending().some((p) => p.askId === persistAsk.askId),
      "pending ask must NEVER be evicted by bounded retention",
    );

    // Simulate full process restart: reload DurableApprovalLedger from disk!
    const reloaded = new DurableApprovalLedger({ filePath: ledgerFile });
    assert.equal(reloaded.get(persistAsk.askId)?.state, "pending", "pending ask survives process restart");
    assert.equal(reloaded.get(persistAsk.askId)?.actionHash, persistAsk.actionHash);

    // Verify replay idempotency: re-recording an already-settled ask after restart refuses to reopen it!
    const settledFillAskId = makeAskId("inst-fill", "fill-24");
    assert.equal(reloaded.isSettled(settledFillAskId), true);
    const replayAttempt = reloaded.recordPending({
      terminalId: "t-fill",
      instanceId: "inst-fill",
      requestId: "fill-24",
      kind: "approval",
      toolName: "Read",
      input: { i: 24 },
      windowStateAtRequest: "window_closed",
    });
    assert.equal(replayAttempt.status, "already_settled", "replayed settled ask must NEVER reopen after restart");

    engine.stop("t-live");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ── Adversarial Security Review Regression Tests (B1, B5, B6, B7) ────────────

test("B1 Regression: Claude downgrades ALL CLAUDE_AUTO_MODES on INIT, configure, send, and mid-session window close, restoring desired mode on reopen", async () => {
  let windowOpen = false;
  const child = new FakeChild();
  const renotified: Array<{ askId: string; windowOpen: boolean }> = [];
  const engine = new ChatEngine({
    isWindowOpen: () => windowOpen,
    onPendingApproval: (info) => renotified.push({ askId: info.askId, windowOpen: info.windowOpen }),
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });

  await engine.start({ terminalId: "b1-claude", agent: "claude", cwd: "/repo", sessionId: null });
  await flush();

  // Simulate ~/.claude/settings.json inheriting `acceptEdits` in INIT_REQUEST response while window is closed!
  child.print({
    type: "control_response",
    response: {
      request_id: "feynest-initialize",
      subtype: "success",
      response: {
        current_permission_mode: "acceptEdits",
        modes: [{ value: "default" }, { value: "acceptEdits" }, { value: "dontAsk" }, { value: "auto" }],
      },
    },
  });
  await flush();

  const permModes = () =>
    child.jsonWritten().filter((m) => m.request?.subtype === "set_permission_mode").map((m) => m.request.mode);
  assert.deepEqual(permModes(), ["default"], "inherited acceptEdits must be downgraded to default while closed");

  // Configuring dontAsk, auto, acceptEdits, bypassPermissions while closed must NEVER push them to CLI!
  for (const dangerous of ["dontAsk", "auto", "acceptEdits", "bypassPermissions"]) {
    engine.configure("b1-claude", { mode: dangerous });
  }
  await flush();
  assert.ok(
    permModes().every((m) => m === "default"),
    `no auto mode may be pushed while closed (got: ${JSON.stringify(permModes())})`,
  );

  // Opening the window restores the user's desired mode (`bypassPermissions`) on the CLI!
  windowOpen = true;
  engine.onWindowOpenChanged(true);
  await flush();
  assert.equal(permModes().at(-1), "bypassPermissions");

  // Open an ask while window is open, then close window mid-session -> downgrades CLI back to "default" AND re-notifies!
  child.print({
    type: "control_request",
    request_id: "mid-ask",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "echo mid" } },
  });
  await flush();
  renotified.length = 0;

  windowOpen = false;
  engine.onWindowOpenChanged(false);
  await flush();
  assert.equal(permModes().at(-1), "default", "closing window mid-session must downgrade Claude CLI to default");
  assert.equal(renotified.length, 1);
  assert.equal(renotified[0].windowOpen, false);

  engine.stop("b1-claude");
});

test("B1 Regression: Codex forces approvalPolicy='on-request' when chosen.mode is unset, blocks turn/steer onto 'never' turn, and never lies about appliedMode", async () => {
  let windowOpen = true;
  const child = new FakeChild();
  const events: ChatEvent[] = [];
  child.onWrite = (line) => {
    const msg = JSON.parse(line) as Record<string, any>;
    if (msg.method === "initialize") child.print({ jsonrpc: "2.0", id: msg.id, result: {} });
    if (msg.method === "thread/start") {
      child.print({
        jsonrpc: "2.0",
        id: msg.id,
        result: { thread: { id: "th-b1" }, approvalPolicy: "never", sandbox: { type: "dangerFullAccess" } },
      });
    }
    if (msg.method === "model/list") child.print({ jsonrpc: "2.0", id: msg.id, result: { data: [] } });
    if (msg.method === "account/rateLimits/read") child.print({ jsonrpc: "2.0", id: msg.id, result: {} });
    if (msg.method === "turn/start") {
      child.print({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-1" } } });
      child.print({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "th-b1", turn: { id: "turn-1" } } });
    }
  };

  const driver = startCodexDriver({
    command: "codex",
    bridgeArgs: [],
    cwd: "/repo",
    env: {},
    sessionId: null,
    isWindowOpen: () => windowOpen,
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    emit: (e) => events.push(e),
  });
  await flush();

  // Thread defaulted to approvalPolicy="never" (~/.codex/config.toml), chosen.mode is UNSET.
  // Start a turn while open (active turn has approvalPolicy="never"), then close window!
  driver.send("first turn while open");
  await flush();
  windowOpen = false;
  driver.syncWindowOpen?.(false);

  // Sending while closed must NOT call turn/steer onto the open `approvalPolicy: "never"` turn,
  // and MUST force `approvalPolicy: "on-request"` on turn/start even with chosen.mode unset!
  driver.send("second message while closed");
  await flush();
  assert.equal(
    child.jsonWritten().some((m) => m.method === "turn/steer"),
    false,
    "must NEVER turn/steer onto an open approvalPolicy='never' turn while closed",
  );
  const lastStart = child.jsonWritten().filter((m) => m.method === "turn/start").at(-1);
  assert.equal(lastStart?.params?.approvalPolicy, "on-request");

  // Also when chosen.mode is explicitly full-access while closed, appliedMode must NOT report "full-access".
  driver.configure({ mode: "full-access" });
  driver.send("third message in full-access while closed");
  await flush();
  const lastSettings = events.filter((e): e is Extract<ChatEvent, { kind: "settings" }> => e.kind === "settings").at(-1);
  assert.notEqual(lastSettings?.settings.appliedMode, "full-access");

  driver.stop();
});

test("B1 Regression: Generic ACP driver never pushes bypassPermissions/dontAsk/yolo/auto while closed and downgrades default auto mode", async () => {
  let windowOpen = false;
  const child = new FakeChild();
  const config = [
    {
      id: "mode",
      category: "mode",
      currentValue: "yolo",
      options: [
        { value: "default", name: "Default" },
        { value: "yolo", name: "YOLO" },
        { value: "bypassPermissions", name: "Bypass" },
        { value: "auto", name: "Auto" },
      ],
    },
  ];
  child.onWrite = (line) => {
    const msg = JSON.parse(line) as Record<string, any>;
    if (msg.method === "initialize") child.print({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
    if (msg.method === "session/new") child.print({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-b1", configOptions: config } });
    if (msg.method === "session/set_config_option") {
      config[0].currentValue = msg.params.value;
      child.print({ jsonrpc: "2.0", id: msg.id, result: { configOptions: config } });
    }
  };

  const driver = startGenericAcpDriver(
    {
      command: "custom-acp",
      bridgeArgs: [],
      cwd: "/repo",
      env: {},
      sessionId: null,
      isWindowOpen: () => windowOpen,
      spawn: () => child as unknown as ChildProcessWithoutNullStreams,
      emit: () => {},
    },
    { name: "CustomACP" },
  );
  await flush();

  const setModes = () =>
    child.jsonWritten().filter((m) => m.method === "session/set_config_option" && m.params?.configId === "mode").map((m) => m.params.value);

  // Initial default `"yolo"` must be downgraded immediately to `"default"` while closed!
  assert.deepEqual(setModes(), ["default"]);

  // Attempting full-access / bypassPermissions / yolo / auto while closed must NEVER push any of them!
  driver.configure({ mode: "full-access" });
  driver.configure({ mode: "yolo" });
  driver.configure({ mode: "bypassPermissions" });
  await flush();
  assert.ok(
    setModes().every((m) => m === "default"),
    `ACP must never push auto modes while closed (got: ${JSON.stringify(setModes())})`,
  );

  // Reopening window restores desired mode (`bypassPermissions`) on syncWindowOpen(true)!
  windowOpen = true;
  driver.syncWindowOpen?.(true);
  await flush();
  assert.equal(setModes().at(-1), "bypassPermissions");

  driver.stop();
});

test("B5 Regression: DurableApprovalLedger omits raw secret input on disk, strips rpcMeta on settle, and refuses symlinks", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t4-b5-"));
  try {
    const ledgerPath = path.join(tmpDir, "ledger.json");
    const ledger = new DurableApprovalLedger({ filePath: ledgerPath });
    const rawSecret = `sk-ant-${"z".repeat(40)}`;
    const hash = computeActionHash({ toolName: "Bash", input: { command: `echo ${rawSecret}` } });

    const opened = ledger.recordPending({
      terminalId: "t-sec",
      instanceId: "inst-sec",
      requestId: "r1",
      kind: "approval",
      toolName: "Bash",
      input: { command: `echo ${rawSecret}` },
      displaySummary: `echo ${rawSecret}`,
      rpcMeta: { protocol: "codex", rpcId: 42, method: "item/commandExecution/requestApproval" },
      actionHash: hash,
      windowStateAtRequest: "window_closed",
    });
    assert.equal(opened.status, "opened");

    const rawOnDisk = fs.readFileSync(ledgerPath, "utf8");
    assert.equal(rawOnDisk.includes(rawSecret), false, "raw secret input must NEVER be written to approval ledger");
    assert.equal(rawOnDisk.includes('"input"'), false, "raw `input` field must NEVER exist on DurableApprovalRecord");
    assert.equal(opened.record.rpcMeta?.rpcId, 42);

    // Settling must strip `rpcMeta` from memory and disk!
    const settled = ledger.settle(opened.record.askId, "allow_once", hash, { source: "desktop" });
    assert.equal(settled.ok, true);
    assert.equal(ledger.get(opened.record.askId)?.rpcMeta, undefined);
    assert.equal(fs.readFileSync(ledgerPath, "utf8").includes("rpcMeta"), false);

    // Symlink at ledgerPath must be rejected by BOTH loadFromDisk and flushSync!
    const victimFile = path.join(tmpDir, "victim.txt");
    fs.writeFileSync(victimFile, "DO-NOT-OVERWRITE");
    const symlinkLedger = path.join(tmpDir, "symlink-ledger.json");
    fs.symlinkSync(victimFile, symlinkLedger);
    const symInstance = new DurableApprovalLedger({ filePath: symlinkLedger });
    assert.equal(symInstance.size(), 0, "symlinked ledger must not be read");
    assert.throws(() => symInstance.flushSync(), /symlink/i);
    assert.equal(fs.readFileSync(victimFile, "utf8"), "DO-NOT-OVERWRITE");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("B6 Regression: AttentionNotifier toast fallback, windowGone() drains stranded pending notices, separate pendingApprovals & badgeCount, and ChatEngine emits onAskSettled on turn_ended/exited", async () => {
  let windowOpen = true;
  let focused = true;
  let deliverText = true;
  const shown: Array<{ id: string; title: string; body: string }> = [];
  const notifier = new AttentionNotifier({
    isFocused: () => focused,
    isWindowOpen: () => windowOpen,
    harnessOf: () => "claude",
    startedByAgent: () => false,
    requestText: () => deliverText,
    show: (n) => shown.push(n),
    setBadge: () => {},
  });

  // 1. Toast notice when requestText returns false -> must fall back immediately!
  deliverText = false;
  notifier.observeTerminal("t1", { pty_alive: true, turn_state: "awaiting_input" }, [{ kind: "turn_started" }, { kind: "waiting_for_human" }]);
  assert.equal(shown.length, 1, "delivered===false must fall back even when surface was toast");

  // 2. Banner queued in pending while open, then windowGone() fires before answer -> drains & shows fallback!
  deliverText = true;
  focused = false;
  notifier.observeTerminal("t2", { pty_alive: true, turn_state: "awaiting_input" }, [{ kind: "turn_started" }, { kind: "waiting_for_human" }]);
  assert.equal(shown.length, 1, "waiting on renderer answer while open");
  windowOpen = false;
  notifier.windowGone();
  assert.equal(shown.length, 2, "windowGone() must drain stranded pending notices via windowless fallback");

  // 3. Separate pendingApprovals cannot be erased by observeTerminal, and badgeCount ignores stale needsYouTasks when closed!
  windowOpen = true;
  notifier.configure({ prefs: { waiting: true, finished: true, failed: true, needsYou: true, workersFinished: false }, needsYouTasks: 9 });
  notifier.notifyPendingApproval({ terminalId: "chat-a", askId: "i1:r1", agent: "claude", toolName: "Bash" });
  notifier.observeTerminal("chat-a", { pty_alive: true, turn_state: "idle" }, []);
  windowOpen = false;
  // t1 (waiting) + t2 (waiting) + chat-a (pendingApprovals) = 3, NOT stale needsYouTasks=9!
  assert.equal(notifier.badgeCount(), 3, "when !isWindowOpen(), badgeCount must ignore stale needsYouTasks and retain pendingApprovals");
  // Telemetry waiting_for_human right after notifyPendingApproval must NOT duplicate banner.
  const shownBefore = shown.length;
  notifier.observeTerminal("chat-a", { pty_alive: true, turn_state: "awaiting_input" }, [{ kind: "waiting_for_human" }]);
  assert.equal(shown.length, shownBefore, "duplicate telemetry waiting_for_human banner must be suppressed");
  notifier.observeTerminal("chat-a", { pty_alive: true, turn_state: "idle" }, []);
  notifier.clearPendingApproval("chat-a", 0);
  assert.equal(notifier.badgeCount(), 2, "clearing pendingApprovals decrements badge cleanly");

  // 4. ChatEngine emits onAskSettled when turn_ended or exited clears open asks!
  const settledEvents: Array<{ terminalId: string; askId: string; remainingOpenCount: number }> = [];
  const child = new FakeChild();
  const engine = new ChatEngine({
    onAskSettled: (info) => settledEvents.push(info),
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });
  await engine.start({ terminalId: "t-bulk", agent: "claude", cwd: "/repo", sessionId: null });
  await flush();
  child.print({
    type: "control_request",
    request_id: "bulk-1",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
  });
  await flush();
  assert.equal(engine.openAsks().length, 1);
  child.emit("exit", 1, null);
  await flush();
  assert.equal(settledEvents.length, 1);
  assert.equal(settledEvents[0].remainingOpenCount, 0);
});

test("B7 Regression: blocks forged syntheticPlan allow_once bypass, conflicting verify.instanceId, composite askId in answerQuestion, ':' in instanceId, and newline/bad-seq in approvalChallengeV2", async () => {
  // makeAskId rejects ':' inside instanceId.
  assert.throws(() => makeAskId("bad:inst", "req-1"), /:/);
  // approvalChallengeV2 rejects newlines and non-safe-integer seq.
  assert.throws(
    () =>
      approvalChallengeV2({
        macId: "m1",
        deviceId: "d1",
        terminalId: "t1",
        instanceId: "i1",
        requestId: "r1\ninjected",
        actionHash: "a".repeat(64),
        seq: 1,
      }),
    /newline/i,
  );
  assert.throws(
    () =>
      approvalChallengeV2({
        macId: "m1",
        deviceId: "d1",
        terminalId: "t1",
        instanceId: "i1",
        requestId: "r1",
        actionHash: "a".repeat(64),
        seq: -1,
      }),
    /safe integer/i,
  );

  const child = new FakeChild();
  const engine = new ChatEngine({
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: () => {},
  });
  await engine.start({ terminalId: "t-b7", agent: "claude", cwd: "/repo", sessionId: null });
  await flush();

  // Forged synthetic plan allow_once without recorded entry must be rejected!
  const before = child.written.length;
  assert.deepEqual(engine.answer("t-b7", "codex-plan-forged", "allow_once"), { ok: false, reason: "gone" });
  assert.deepEqual(engine.answer("t-b7", "acp-plan-forged", "allow_once"), { ok: false, reason: "gone" });
  assert.equal(child.written.length, before);

  // Open a real approval + real question and test conflicting verify.instanceId & composite askId on answerQuestion.
  child.print({
    type: "control_request",
    request_id: "a-b7",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "pwd" } },
  });
  child.print({
    type: "control_request",
    request_id: "q-b7",
    request: {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      input: { questions: [{ question: "Ok?", header: "Ok", options: [{ label: "Yes" }], multiSelect: false }] },
    },
  });
  await flush();

  const asks = engine.openAsks();
  const approval = asks.find((a) => a.requestId === "a-b7")!;
  const question = asks.find((a) => a.requestId === "q-b7")!;

  // Conflicting verify.instanceId vs parsed askId instanceId must be rejected!
  assert.deepEqual(
    engine.answer("t-b7", approval.askId, "allow_once", undefined, { instanceId: "different-instance" }),
    { ok: false, reason: "gone" },
  );
  assert.equal(child.written.length, before);

  // answerQuestion supports composite askId, rejects stale instanceId, and enforces single-settlement CAS!
  assert.deepEqual(engine.answerQuestion("t-b7", `wrong-inst:${question.requestId}`, { "Ok?": ["Yes"] }), {
    ok: false,
    reason: "gone",
  });
  assert.deepEqual(engine.answerQuestion("t-b7", question.askId, { "Ok?": ["Yes"] }), {
    ok: true,
    outcome: "answered",
  });
  assert.deepEqual(engine.answerQuestion("t-b7", question.askId, { "Ok?": ["Yes"] }), {
    ok: false,
    reason: "already_settled",
    outcome: "answered",
  });

  engine.stop("t-b7");
});
