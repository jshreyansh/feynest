import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { PublishedActivity } from "../shared/agent-activity";
import type { RelayClientFrame } from "../shared/relay-protocol";
import {
  pairingTranscript,
  type MobileCommand,
  type MobileEvent,
  type MobileWire,
} from "../shared/mobile-protocol";
import {
  extractMobileSnapshotFromState,
  MOBILE_NOTES_MAX,
  MOBILE_NOTE_BODY_MAX,
  MOBILE_NOTE_PREVIEW_MAX,
  MOBILE_NOTE_TITLE_MAX,
  MobileSnapshotCache,
  type SavedTerminalLaunchSpec,
} from "../electron/mobile-bridge/state-snapshot";
import {
  createWindowlessMobileAdapters,
  WINDOW_CLOSED_REFUSAL,
} from "../electron/mobile-bridge/windowless-actions";
import { MobileService } from "../electron/mobile-bridge/service";
import type { SocketLike } from "../electron/mobile-bridge/relay-client";
import { hmac, keyFromX963, open, seal, x963FromKey } from "../electron/mobile-bridge/device-crypto";
import { ChatEngine } from "../electron/manager-chat/chat-engine";
import { DurableApprovalLedger } from "../electron/manager-chat/approval-ledger";
import {
  buildDisposableTrayMenuItems,
  DisposableWindowTrayController,
  formatDisposableTrayTooltip,
  type TrayHandle,
  type TrayMenuItemSpec,
} from "../electron/disposable-window-tray";

const flush = () => new Promise<void>((r) => setTimeout(r, 20));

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

class FakeRelaySocket implements SocketLike {
  readyState = 0;
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  private handlers: Record<string, Array<(arg?: unknown) => void>> = {};

  constructor(readonly url: string) {}

  on(event: string, fn: (...args: any[]) => void) {
    (this.handlers[event] ??= []).push(fn);
    return this;
  }

  emit(event: string, arg?: unknown) {
    for (const fn of this.handlers[event] ?? []) fn(arg);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }

  openNow() {
    this.readyState = 1;
    this.emit("open");
  }

  welcome(devices: Array<{ id: string; name: string; online: boolean; push?: boolean }> = []) {
    this.emit(
      "message",
      JSON.stringify({
        t: "welcome",
        v: 1,
        role: "mac",
        id: "mac",
        devices: devices.map((d) => ({
          id: d.id,
          name: d.name,
          kind: "phone",
          addedAt: 1,
          online: d.online,
          push: d.push ?? true,
        })),
      }),
    );
  }

  deliverFromPhone(deviceId: string, wire: MobileWire) {
    this.emit("message", JSON.stringify({ t: "recv", from: deviceId, wire, at: Date.now() }));
  }

  frames(): RelayClientFrame[] {
    return this.sent.filter((s) => s !== "ping").map((s) => JSON.parse(s) as RelayClientFrame);
  }

  wiresTo(deviceId: string): MobileWire[] {
    return this.frames()
      .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send" && f.to === deviceId)
      .map((f) => f.wire as MobileWire);
  }
}

class TestPhone {
  readonly deviceId = crypto.randomUUID();
  readonly agree = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly faceId = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  key: Buffer | null = null;
  seq = 0;

  pairRequest(macId: string, code: string): MobileWire {
    const agreeKey = x963FromKey(this.agree.publicKey);
    const faceIdKey = x963FromKey(this.faceId.publicKey);
    return {
      kind: "pair_request",
      deviceId: this.deviceId,
      deviceName: "Test iPhone",
      agreeKey,
      faceIdKey,
      proof: hmac(code, pairingTranscript({ macId, deviceId: this.deviceId, agreeKey, faceIdKey })),
    };
  }

  derive(macId: string, macAgreeKey: string): void {
    const secret = crypto.diffieHellman({
      privateKey: this.agree.privateKey,
      publicKey: keyFromX963(macAgreeKey),
    });
    this.key = Buffer.from(
      crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId}`), Buffer.from("feynest-mobile-v1"), 32),
    );
  }

  command(cmd: MobileCommand): MobileWire {
    this.seq += 1;
    return {
      kind: "cmd",
      from: this.deviceId,
      box: seal(this.key!, JSON.stringify({ v: 1, seq: this.seq, at: new Date().toISOString(), cmd })),
    };
  }

  readAll(wires: MobileWire[]): MobileEvent[] {
    const out: MobileEvent[] = [];
    for (const wire of wires) {
      if (wire.kind !== "evt" || wire.to !== this.deviceId) continue;
      const plain = open(this.key!, wire.box);
      if (plain) out.push(JSON.parse(plain) as MobileEvent);
    }
    return out;
  }
}

function makeSamplePersistedState() {
  const manyStickies = Array.from({ length: 65 }, (_, i) => ({
    id: `note-${i + 1}`,
    type: "sticky",
    text:
      i === 0
        ? `# ${"Title ".repeat(30)}\n${"Body line with   extra\nspaces. ".repeat(600)}`
        : i === 1
          ? "   \n   "
          : `Note ${i + 1}\nDetails for note ${i + 1}`,
  }));
  return {
    version: 3,
    workspace: {
      version: 3,
      activeCanvasId: "wd-active",
      canvases: [
        {
          id: "wd-active",
          name: "App Factory",
          workspaceManagerTerminalId: "t-mgr",
          scene: {
            projects: [
              {
                id: "proj-1",
                name: "tacit",
                path: "/Users/secretuser/private/tacit",
                worktrees: [
                  {
                    id: "wt-main",
                    name: "main",
                    path: "/Users/secretuser/private/tacit",
                    isPrimary: true,
                    terminals: [
                      {
                        id: "t-mgr",
                        type: "claude",
                        title: "Claude Code",
                        customTitle: "App Factory Lead",
                        chatMode: true,
                        sessionId: "sess-mgr-1",
                        profileId: "prof-1",
                        accountId: "acct-1",
                        origin: "user",
                      },
                      {
                        id: "t-codex-pty",
                        type: "codex",
                        title: "Codex",
                        agentName: "QA Worker",
                        chatMode: false,
                        parentTerminalId: "t-mgr",
                        origin: "agent",
                        autoApprove: true,
                      },
                      {
                        id: "t-stashed",
                        type: "claude",
                        title: "Stashed Claude",
                        stashed: true,
                        chatMode: true,
                      },
                      {
                        id: "t-shell",
                        type: "shell",
                        title: "zsh",
                        chatMode: false,
                      },
                    ],
                  },
                  {
                    id: "wt-feat",
                    name: "feat/mobile",
                    path: "/Users/secretuser/private/tacit/.worktrees/feat-mobile",
                    isPrimary: false,
                    terminals: [
                      {
                        id: "t-custom-acp",
                        type: "custom",
                        customAgentId: "acp:goose",
                        title: "Goose",
                        chatMode: true,
                      },
                      {
                        id: "t-custom-pty",
                        type: "custom",
                        customAgentId: "custom:aider",
                        title: "Aider",
                        chatMode: false,
                      },
                    ],
                  },
                ],
              },
              {
                // Corrupt project name carrying an absolute path must be sanitized!
                id: "proj-corrupt",
                name: "/Users/secretuser/top-secret/payments-core",
                path: "/Users/secretuser/top-secret/payments-core",
                worktrees: [
                  {
                    id: "wt-win",
                    name: "C:\\Users\\secretuser\\worktrees\\hotfix",
                    path: "C:\\Users\\secretuser\\worktrees\\hotfix",
                    isPrimary: false,
                    terminals: [],
                  },
                  {
                    id: "wt-primary",
                    name: "main",
                    path: "/Users/secretuser/top-secret/payments-core",
                    isPrimary: true,
                    terminals: [],
                  },
                ],
              },
            ],
            board: [
              { id: "rect-1", type: "rect", text: "Not a sticky" },
              ...manyStickies,
            ],
            stashedTerminals: [
              { id: "t-stashed-2", terminal: { id: "t-stashed-2", type: "claude", title: "Hidden" } },
            ],
          },
        },
        {
          id: "wd-bg",
          name: "Content Factory",
          workspaceManagerTerminalId: "t-bg-mgr",
          scene: {
            projects: [
              {
                id: "proj-bg",
                name: "site",
                path: "/Users/secretuser/private/site",
                worktrees: [
                  {
                    id: "wt-bg-main",
                    name: "main",
                    path: "/Users/secretuser/private/site",
                    isPrimary: true,
                    terminals: [
                      {
                        id: "t-bg-mgr",
                        type: "antigravity",
                        title: "Antigravity",
                        chatMode: true,
                        sessionId: "sess-bg-1",
                        autoApprove: false,
                      },
                    ],
                  },
                ],
              },
            ],
            board: [{ id: "bg-note-1", type: "sticky", text: "## Launch checklist\nShip v0.67" }],
          },
        },
      ],
    },
  };
}

// ── 1. Pure Snapshot Extraction & Security Tests ─────────────────────────────

test("extractMobileSnapshotFromState: multi-workdesk parity, stashed excluded, notes bounded, terminalSpecs internal, ZERO raw paths", () => {
  const raw = makeSamplePersistedState();
  const snap = extractMobileSnapshotFromState(raw, {
    customAgentSupportsChat: (id) => id === "acp:goose",
  });

  // Managers match active + background canvases.
  assert.deepEqual(snap.managers, [
    {
      terminalId: "t-mgr",
      workdeskId: "wd-active",
      workdeskName: "App Factory",
      name: "App Factory Lead",
      type: "claude",
      chat: true,
    },
    {
      terminalId: "t-bg-mgr",
      workdeskId: "wd-bg",
      workdeskName: "Content Factory",
      name: "Antigravity",
      type: "antigravity",
      chat: true,
    },
  ]);

  // Workdesks active flag, folders, threads, stashed/shell exclusion.
  assert.equal(snap.workdesks.length, 2);
  const activeWd = snap.workdesks[0]!;
  assert.equal(activeWd.workdeskId, "wd-active");
  assert.equal(activeWd.active, true);
  assert.equal(activeWd.managerId, "t-mgr");
  assert.equal(activeWd.noteCount, 65, "noteCount reflects full sticky count before 60-note slice");

  // Stashed terminals and plain shell terminals excluded from threads.
  const threadIds = activeWd.threads.map((t) => t.terminalId);
  assert.deepEqual(threadIds, ["t-mgr", "t-codex-pty", "t-custom-acp", "t-custom-pty"]);
  assert.equal(threadIds.includes("t-stashed"), false);
  assert.equal(threadIds.includes("t-stashed-2"), false);
  assert.equal(threadIds.includes("t-shell"), false);

  // Thread metadata parity.
  const codexPty = activeWd.threads.find((t) => t.terminalId === "t-codex-pty")!;
  assert.equal(codexPty.name, "QA Worker");
  assert.equal(codexPty.chat, false);
  assert.equal(codexPty.canChat, true);
  assert.equal(codexPty.isManager, false);
  assert.equal(codexPty.parentTerminalId, "t-mgr");
  assert.equal(codexPty.origin, "agent");
  assert.equal(codexPty.folderId, "proj-1:wt-main");
  assert.equal(codexPty.folderName, "tacit");

  const customAcp = activeWd.threads.find((t) => t.terminalId === "t-custom-acp")!;
  assert.equal(customAcp.canChat, true);
  assert.equal(customAcp.folderName, "tacit · feat/mobile");

  const customPty = activeWd.threads.find((t) => t.terminalId === "t-custom-pty")!;
  assert.equal(customPty.canChat, false);

  // Notes extraction & bounds.
  const activeNotes = snap.notesByWorkdesk["wd-active"]!;
  assert.equal(activeNotes.length, MOBILE_NOTES_MAX);
  assert.ok(activeNotes[0]!.title.length <= MOBILE_NOTE_TITLE_MAX);
  assert.equal(activeNotes[0]!.title.startsWith("#"), false, "leading markdown heading # stripped");
  assert.ok(activeNotes[0]!.preview.length <= MOBILE_NOTE_PREVIEW_MAX);
  assert.equal(activeNotes[0]!.preview.includes("\n"), false, "preview collapses whitespace");
  assert.ok(activeNotes[0]!.body.length <= MOBILE_NOTE_BODY_MAX);
  assert.equal(activeNotes[1]!.title, "Note", "empty sticky falls back to 'Note'");

  const bgNotes = snap.notesByWorkdesk["wd-bg"]!;
  assert.equal(bgNotes.length, 1);
  assert.equal(bgNotes[0]!.title, "Launch checklist");

  // Internal terminalSpecs captured for main process only (including cwd & resume metadata).
  const mgrSpec = snap.terminalSpecs.get("t-mgr")!;
  assert.equal(mgrSpec.cwd, "/Users/secretuser/private/tacit");
  assert.equal(mgrSpec.sessionId, "sess-mgr-1");
  assert.equal(mgrSpec.profileId, "prof-1");
  assert.equal(mgrSpec.accountId, "acct-1");
  assert.equal(mgrSpec.canChat, true);
  assert.equal(snap.terminalSpecs.has("t-stashed"), false);
  assert.equal(snap.terminalSpecs.get("t-codex-pty")?.autoApprove, true);
  assert.equal(snap.terminalSpecs.get("t-custom-pty")?.canChat, false);

  // SECURITY: ZERO raw filesystem paths may appear anywhere in wire-facing payloads!
  const wireJson = JSON.stringify({
    managers: snap.managers,
    workdesks: snap.workdesks,
    notesByWorkdesk: snap.notesByWorkdesk,
  });
  assert.equal(wireJson.includes("/Users/"), false, "no POSIX user path may leak");
  assert.equal(wireJson.includes("secretuser"), false, "no raw path username may leak");
  assert.equal(wireJson.includes(".worktrees"), false, "no worktree path may leak");
  assert.equal(wireJson.includes("C:\\\\Users"), false, "no Windows path may leak");
  // Sanitized basenames preserved cleanly.
  const corruptFolder = activeWd.folders.find((f) => f.folderId === "proj-corrupt:wt-win")!;
  assert.equal(corruptFolder.projectName, "payments-core");
  assert.equal(corruptFolder.worktreeName, "hotfix");
});

// ── 2. MobileSnapshotCache & createWindowlessMobileAdapters ──────────────────

test("MobileSnapshotCache + createWindowlessMobileAdapters: live caching, empty-on-close protection, headless startChat/configureChat, valid layout refusal", async () => {
  const persisted = makeSamplePersistedState();
  const cache = new MobileSnapshotCache({
    loadPersistedState: () => persisted,
    customAgentSupportsChat: (id) => id === "acp:goose",
  });

  let windowOpen = true;
  let rendererReturnsEmpty = false;
  let rendererThrows = false;
  const startedHeadless: SavedTerminalLaunchSpec[] = [];
  const configuredHeadless: Array<{ terminalId: string; change: Record<string, unknown> }> = [];
  const runningChats = new Set<string>(["t-mgr"]);

  const adapters = createWindowlessMobileAdapters({
    cache,
    isWindowAvailable: () => windowOpen,
    isChatRunning: (id) => runningChats.has(id),
    renderer: {
      managers: async () => {
        if (rendererThrows) throw new Error("Object has been destroyed");
        if (rendererReturnsEmpty) return [];
        return [
          {
            terminalId: "t-mgr",
            workdeskId: "wd-active",
            workdeskName: "App Factory (Live)",
            name: "Live Lead",
            type: "claude",
            chat: true,
          },
        ];
      },
      workdesks: async () => {
        if (rendererThrows) throw new Error("Object has been destroyed");
        if (rendererReturnsEmpty) return [];
        return [
          {
            workdeskId: "wd-active",
            name: "App Factory (Live)",
            active: true,
            managerId: "t-mgr",
            folders: [{ folderId: "proj-1:wt-main", projectName: "tacit", isPrimary: true }],
            threads: [
              {
                terminalId: "t-mgr",
                name: "Live Lead",
                type: "claude",
                chat: true,
                canChat: true,
                isManager: true,
                folderId: "proj-1:wt-main",
                folderName: "tacit",
              },
              {
                terminalId: "t-codex-pty",
                name: "QA Worker",
                type: "codex",
                chat: false,
                canChat: true,
                isManager: false,
                folderId: "proj-1:wt-main",
                folderName: "tacit",
              },
            ],
            noteCount: 1,
          },
        ];
      },
      workdeskNotes: async (wdId) => {
        if (rendererThrows) throw new Error("Object has been destroyed");
        if (rendererReturnsEmpty) return [];
        return wdId === "wd-active"
          ? [{ id: "live-n1", workdeskId: wdId, title: "Live Note", preview: "Fresh", body: "Fresh body" }]
          : [];
      },
      spawnAgent: async () => ({
        ok: true,
        thread: {
          terminalId: "t-new",
          workdeskId: "wd-active",
          workdeskName: "App Factory (Live)",
          name: "New Agent",
          agent: "claude",
          chat: true,
        },
      }),
    },
    startHeadlessChat: async (spec) => {
      startedHeadless.push(spec);
      runningChats.add(spec.terminalId);
      return { ok: true };
    },
    configureHeadlessChat: async (terminalId, change) => {
      configuredHeadless.push({ terminalId, change });
      return { ok: true };
    },
  });

  // 1. Open window uses live renderer and caches it.
  const liveWds = (await adapters.workdesks()) as Array<{ name: string; threads: unknown[] }>;
  const liveMgrs = (await adapters.managers()) as Array<{ name: string }>;
  const liveNotes = await adapters.workdeskNotes("wd-active");
  assert.equal(liveWds[0]!.name, "App Factory (Live)");
  assert.equal(liveMgrs[0]!.name, "Live Lead");
  assert.equal(liveNotes[0]!.title, "Live Note");
  assert.equal(cache.getSource(), "renderer");

  // 2. Renderer returning [] during teardown or throwing NEVER wipes valid cached snapshot!
  rendererReturnsEmpty = true;
  assert.equal(((await adapters.workdesks()) as unknown[]).length, 1);
  assert.equal(((await adapters.managers()) as unknown[]).length, 1);
  assert.equal((await adapters.workdeskNotes("wd-active")).length, 1);

  rendererThrows = true;
  assert.equal(((await adapters.workdesks()) as unknown[]).length, 1);
  assert.equal(((await adapters.managers()) as unknown[]).length, 1);

  // 3. Window closes -> seamlessly serves cached data without touching renderer!
  windowOpen = false;
  const closedWds = (await adapters.workdesks()) as Array<{ name: string; threads: Array<{ terminalId: string; chat: boolean }> }>;
  assert.equal(closedWds.length, 1);
  assert.equal(closedWds[0]!.name, "App Factory (Live)");
  assert.equal((await adapters.managers() as unknown[]).length, 1);
  assert.equal((await adapters.workdeskNotes("wd-active"))[0]!.title, "Live Note");

  // 4. Windowless startChat starts a chat-capable terminal headlessly via persisted terminalSpecs!
  const startOk = await adapters.startChat("t-codex-pty");
  assert.deepEqual(startOk, { ok: true });
  assert.equal(startedHeadless.length, 1);
  assert.equal(startedHeadless[0]!.cwd, "/Users/secretuser/private/tacit");
  assert.equal(startedHeadless[0]!.type, "codex");
  // Cached snapshot immediately reflects chat: true for the newly started terminal!
  const afterStartWds = (await adapters.workdesks()) as Array<{ threads: Array<{ terminalId: string; chat: boolean }> }>;
  assert.equal(afterStartWds[0]!.threads.find((t) => t.terminalId === "t-codex-pty")?.chat, true);

  // Unsupported (pty-only custom agent) and unknown terminals fail cleanly.
  const notAChat = await adapters.startChat("t-custom-pty");
  assert.equal(notAChat.ok, false);
  if (!notAChat.ok) assert.equal(notAChat.refusal, "not_a_chat");

  const unknownTerm = await adapters.startChat("does-not-exist");
  assert.equal(unknownTerm.ok, false);
  if (!unknownTerm.ok) assert.equal(unknownTerm.refusal, "unknown_manager");

  // 5. Windowless configureChat configures a running chat headlessly and refuses stopped chats.
  const cfgOk = await adapters.configureChat("t-mgr", { model: "claude-opus-4-7", effort: "high" });
  assert.deepEqual(cfgOk, { ok: true });
  assert.deepEqual(configuredHeadless, [{ terminalId: "t-mgr", change: { model: "claude-opus-4-7", effort: "high" } }]);

  const cfgStopped = await adapters.configureChat("t-bg-mgr", { effort: "low" });
  assert.equal(cfgStopped.ok, false);
  if (!cfgStopped.ok) assert.equal(cfgStopped.refusal, "not_running");

  // 6. Windowless layout mutations return honest, protocol-valid refusal without crashing!
  const spawnRes = await adapters.spawnAgent({
    workdeskId: "wd-active",
    folderId: "proj-1:wt-main",
    agent: "claude",
  });
  assert.deepEqual(spawnRes, WINDOW_CLOSED_REFUSAL);
  assert.deepEqual(
    await adapters.spawnCloudAgent({ workdeskId: "wd-active", folderId: "proj-1:wt-main", provider: "codex" }),
    WINDOW_CLOSED_REFUSAL,
  );
  assert.deepEqual(await adapters.assignManager({ workdeskId: "wd-active", terminalId: "t-mgr" }), WINDOW_CLOSED_REFUSAL);
  assert.deepEqual(await adapters.removeManager({ workdeskId: "wd-active" }), WINDOW_CLOSED_REFUSAL);
});

// ── 3. Full MobileService + FakeSocket + ChatEngine Windowless Integration ───

test("MobileService windowless integration: close window -> phone sees workdesks/managers/notes + live activity, sends message, settles approval (source=phone), rejects allow_always, bounded prepareForShutdown", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t2b-integ-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const persisted = makeSamplePersistedState();
  const cache = new MobileSnapshotCache({ loadPersistedState: () => persisted });
  cache.refreshFromState(persisted);

  let windowOpen = true;
  const child = new FakeChild();
  const ledgerPath = path.join(tmpDir, "approval-ledger.json");
  const ledger = new DurableApprovalLedger({ filePath: ledgerPath });
  let mobileService!: MobileService;

  const engine = new ChatEngine({
    approvalLedger: ledger,
    isWindowOpen: () => windowOpen,
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: (terminalId, event) => mobileService?.onChatEvent(terminalId, event),
  });
  t.after(() => engine.stopAll());

  await engine.start({ terminalId: "t-mgr", agent: "claude", cwd: "/repo", sessionId: null });
  await flush();

  const liveActivity: PublishedActivity = {
    terminalId: "t-mgr",
    workdeskId: "wd-active",
    life: "live",
    confidence: "full",
    turn: { state: "active", outcome: null, seq: 1, startedAt: Date.now() - 1_000, endedAt: null },
    work: { state: "none" },
    tool: "Bash",
  };

  const adapters = createWindowlessMobileAdapters({
    cache,
    isWindowAvailable: () => windowOpen,
    isChatRunning: (id) => engine.isRunning(id),
    renderer: {
      managers: async () => cache.getManagers(),
      workdesks: async () => cache.getWorkdesks(),
      workdeskNotes: async (wdId) => cache.getNotes(wdId),
    },
    configureHeadlessChat: async (terminalId, change) => {
      engine.configure(terminalId, change);
      return { ok: true };
    },
  });

  const sockets: FakeRelaySocket[] = [];
  mobileService = new MobileService({
    dir: tmpDir,
    secrets: null,
    relay: () => ({ url: "https://relay.example" }),
    connect: (url) => {
      const s = new FakeRelaySocket(url);
      sockets.push(s);
      return s;
    },
    activityOf: (id) => (id === "t-mgr" ? liveActivity : null),
    managers: adapters.managers,
    workdesks: adapters.workdesks,
    workdeskNotes: adapters.workdeskNotes,
    startChat: adapters.startChat,
    configureChat: adapters.configureChat,
    spawnAgent: adapters.spawnAgent,
    assignManager: adapters.assignManager,
    removeManager: adapters.removeManager,
    chat: {
      running: (id) => engine.isRunning(id),
      busy: (id) => engine.isBusy(id),
      transcript: (id) => engine.transcriptOf(id),
      send: (id, text, attachments, opts) => engine.send(id, text, attachments ?? [], { ...opts, fromHost: true, fromPhone: true }),
      interrupt: (id) => engine.interrupt(id),
      answer: (id, requestId, decision, note) => engine.answer(id, requestId, decision, note, { source: "phone" }),
      answerQuestion: (id, requestId, answers) => engine.answerQuestion(id, requestId, answers),
      openAsks: () => engine.openAsks(),
      lastReply: (id) => engine.lastAssistantReply(id)?.text ?? null,
    },
    changed: () => {},
  });
  t.after(() => mobileService.shutdown());

  await mobileService.setEnabled(true);
  const socket = sockets[0]!;
  socket.openNow();
  socket.welcome();

  // Pair a phone over the fake relay.
  const phone = new TestPhone();
  const pairing = mobileService.startPairing().pairing!;
  assert.ok(pairing);
  socket.deliverFromPhone(phone.deviceId, phone.pairRequest(mobileService.macId, pairing.code));
  await flush();
  const pairReply = socket.wiresTo(phone.deviceId).find((w) => w.kind === "pair_result") as Extract<MobileWire, { kind: "pair_result" }>;
  assert.equal(pairReply?.ok, true);
  if (!pairReply?.ok) return;
  phone.derive(mobileService.macId, pairReply.macAgreeKey);

  // Close the desktop window completely!
  windowOpen = false;
  engine.onWindowOpenChanged(false);
  const sentBeforeClose = socket.sent.length;
  await mobileService.notifyWindowStateChanged(false);
  await flush();

  // Phone immediately receives snapshot-backed managers + workdesks (NOT []) with live activity overlay!
  const afterCloseWires = socket.sent
    .slice(sentBeforeClose)
    .map((s) => JSON.parse(s) as RelayClientFrame)
    .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send" && f.to === phone.deviceId)
    .map((f) => f.wire as MobileWire);
  const afterCloseEvents = phone.readAll(afterCloseWires);
  const pushedWds = afterCloseEvents.find((e): e is Extract<MobileEvent, { type: "workdesks" }> => e.type === "workdesks");
  const pushedMgrs = afterCloseEvents.find((e): e is Extract<MobileEvent, { type: "managers" }> => e.type === "managers");
  assert.ok(pushedWds && pushedWds.workdesks.length === 2, "phone must receive all 2 workdesks while window is closed");
  assert.ok(pushedMgrs && pushedMgrs.managers.length === 2, "phone must receive all 2 managers while window is closed");
  const activeThread = pushedWds.workdesks[0]!.threads.find((th) => th.terminalId === "t-mgr")!;
  assert.equal(activeThread.running, true);
  assert.equal((activeThread as { agentState?: string }).agentState, "working");

  // Phone fetches notes while windowless!
  const sentBeforeNotes = socket.sent.length;
  socket.deliverFromPhone(phone.deviceId, phone.command({ type: "list_notes", workdeskId: "wd-bg" }));
  await flush();
  const noteEvents = phone.readAll(
    socket.sent
      .slice(sentBeforeNotes)
      .map((s) => JSON.parse(s) as RelayClientFrame)
      .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send" && f.to === phone.deviceId)
      .map((f) => f.wire as MobileWire),
  );
  const notesEvt = noteEvents.find((e): e is Extract<MobileEvent, { type: "notes" }> => e.type === "notes");
  assert.equal(notesEvt?.notes.length, 1);
  assert.equal(notesEvt?.notes[0]!.title, "Launch checklist");

  // Phone sends a chat message while windowless -> reaches live ChatEngine child stdin!
  const childWritesBeforeMsg = child.written.length;
  socket.deliverFromPhone(
    phone.deviceId,
    phone.command({ type: "send", terminalId: "t-mgr", text: "Status update from iPhone", via: "typed" }),
  );
  await flush();
  assert.ok(child.written.length > childWritesBeforeMsg, "chat message must reach live agent stdin while windowless");
  assert.ok(child.written.some((line) => line.includes("Status update from iPhone")));

  // Child emits a pending approval while windowless -> phone receives ask!
  const sentBeforeAsk = socket.sent.length;
  child.print({
    type: "control_request",
    request_id: "req-winless-1",
    request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "pnpm test" } },
  });
  await flush();
  const askEvents = phone.readAll(
    socket.sent
      .slice(sentBeforeAsk)
      .map((s) => JSON.parse(s) as RelayClientFrame)
      .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send" && f.to === phone.deviceId)
      .map((f) => f.wire as MobileWire),
  );
  assert.ok(askEvents.some((e) => e.type === "ask" && e.ask.requestId === "req-winless-1"));

  // Fail-closed: phone attempting allow_always is REJECTED at BOTH bridge and ledger layers!
  const writesBeforeForbidden = child.written.length;
  const sentBeforeForbidden = socket.sent.length;
  socket.deliverFromPhone(
    phone.deviceId,
    phone.command({
      type: "answer_approval",
      terminalId: "t-mgr",
      requestId: "req-winless-1",
      decision: "allow_always" as unknown as "allow_once",
      via: "tap",
    }),
  );
  await flush();
  const forbiddenEvents = phone.readAll(
    socket.sent
      .slice(sentBeforeForbidden)
      .map((s) => JSON.parse(s) as RelayClientFrame)
      .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send" && f.to === phone.deviceId)
      .map((f) => f.wire as MobileWire),
  );
  assert.ok(
    forbiddenEvents.some((e) => e.type === "result" && !e.ok && e.refusal === "always_allow_not_from_phone"),
    "bridge must reject allow_always from phone",
  );
  // Direct ledger check as defense-in-depth (both legacy answer() and answerVerified() reject allow_always from phone).
  assert.deepEqual(engine.answer("t-mgr", "req-winless-1", "allow_always", undefined, { source: "phone" }), {
    ok: false,
    reason: "invalid",
    problem: "malformed",
  });
  const openWinless = engine.openAsks().find((a) => a.requestId === "req-winless-1")!;
  assert.deepEqual(
    engine.answerVerified({
      terminalId: "t-mgr",
      askId: openWinless.askId,
      decision: "allow_always",
      actionHash: openWinless.actionHash,
      source: "phone",
    }),
    { ok: false, reason: "forbidden_decision" },
  );
  assert.equal(child.written.length, writesBeforeForbidden, "0 stdin bytes written for forbidden allow_always");

  // Legitimate allow_once from phone settles cleanly with { source: "phone" }!
  const sentBeforeAllow = socket.sent.length;
  socket.deliverFromPhone(
    phone.deviceId,
    phone.command({
      type: "answer_approval",
      terminalId: "t-mgr",
      requestId: "req-winless-1",
      decision: "allow_once",
      via: "tap",
    }),
  );
  await flush();
  const allowEvents = phone.readAll(
    socket.sent
      .slice(sentBeforeAllow)
      .map((s) => JSON.parse(s) as RelayClientFrame)
      .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send" && f.to === phone.deviceId)
      .map((f) => f.wire as MobileWire),
  );
  assert.ok(allowEvents.some((e) => e.type === "result" && e.ok));
  assert.ok(allowEvents.some((e) => e.type === "ask_settled" && e.requestId === "req-winless-1"));
  assert.equal(engine.openAsks().length, 0);
  const ledgerEntry = ledger.get(openWinless.askId);
  assert.equal(ledgerEntry?.state, "settled");
  assert.equal(ledgerEntry?.settledBy, "phone");
  assert.ok(
    child.jsonWritten().some((m) => m.type === "control_response" && m.response?.request_id === "req-winless-1"),
    "child stdin must receive control_response for req-winless-1",
  );

  // prepareForShutdown("keep_agents") flushes workdesks cleanly and closes relay socket.
  const sentBeforeShutdown = socket.sent.length;
  await mobileService.prepareForShutdown("keep_agents");
  assert.ok(socket.sent.length > sentBeforeShutdown, "keep_agents shutdown flushes latest workdesks");
  assert.equal(socket.closedWith?.code, 1000, "relay socket closed cleanly");
});

test("MobileService.prepareForShutdown('keep_agents') is strictly bounded <= 500ms even if workdesks() stalls", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t2b-timeout-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const sockets: FakeRelaySocket[] = [];
  let stall = false;
  const svc = new MobileService({
    dir: tmpDir,
    secrets: null,
    relay: () => ({ url: "https://relay.example" }),
    connect: (url) => {
      const s = new FakeRelaySocket(url);
      sockets.push(s);
      return s;
    },
    managers: async () => (stall ? new Promise(() => {}) : []),
    workdesks: async () => (stall ? new Promise(() => {}) : []),
    chat: {
      running: () => false,
      busy: () => false,
      transcript: () => null,
      send: () => false,
      interrupt: () => {},
      answer: () => ({ ok: false, reason: "gone" }),
      answerQuestion: () => ({ ok: false, reason: "gone" }),
      openAsks: () => [],
      lastReply: () => null,
    },
    changed: () => {},
  });
  t.after(() => svc.shutdown());

  await svc.setEnabled(true);
  const s = sockets[0]!;
  s.openNow();
  s.welcome();

  // Pair a phone so broadcastWorkdesks actually runs.
  const phone = new TestPhone();
  const pairing = svc.startPairing().pairing!;
  s.deliverFromPhone(phone.deviceId, phone.pairRequest(svc.macId, pairing.code));
  await flush();

  stall = true;
  const startedAt = Date.now();
  await svc.prepareForShutdown("keep_agents", { timeoutMs: 120 });
  const elapsed = Date.now() - startedAt;
  assert.ok(elapsed < 450, `prepareForShutdown must stay bounded <= 500ms (took ${elapsed}ms)`);
  assert.equal(s.closedWith?.code, 1000);
});

// ── 4. Restart Continuity Test (mainWindow = null from cold boot) ────────────

test("Restart continuity: fresh MobileService with mainWindow=null + persisted state.json + active daemon chat serves workdesks, live chat & pending approval immediately", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "feynest-t2b-restart-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Step 1: Seed paired phone in mobile.json (simulating previous session before restart).
  const phone = new TestPhone();
  const sockets1: FakeRelaySocket[] = [];
  const svc1 = new MobileService({
    dir: tmpDir,
    secrets: null,
    relay: () => ({ url: "https://relay.example" }),
    connect: (url) => {
      const s = new FakeRelaySocket(url);
      sockets1.push(s);
      return s;
    },
    managers: async () => [],
    chat: {
      running: () => false,
      busy: () => false,
      transcript: () => null,
      send: () => false,
      interrupt: () => {},
      answer: () => ({ ok: false, reason: "gone" }),
      answerQuestion: () => ({ ok: false, reason: "gone" }),
      openAsks: () => [],
      lastReply: () => null,
    },
    changed: () => {},
  });
  await svc1.setEnabled(true);
  sockets1[0]!.openNow();
  sockets1[0]!.welcome();
  const pairing = svc1.startPairing().pairing!;
  sockets1[0]!.deliverFromPhone(phone.deviceId, phone.pairRequest(svc1.macId, pairing.code));
  await flush();
  const pairReply = sockets1[0]!.wiresTo(phone.deviceId).find((w) => w.kind === "pair_result") as Extract<MobileWire, { kind: "pair_result" }>;
  assert.equal(pairReply.ok, true);
  if (!pairReply.ok) return;
  phone.derive(svc1.macId, pairReply.macAgreeKey);
  await svc1.shutdown();

  // Persist state.json on disk.
  const statePath = path.join(tmpDir, "state.json");
  fs.writeFileSync(statePath, JSON.stringify(makeSamplePersistedState()), "utf8");

  // Step 2: Boot a brand-new MobileService + ChatEngine with mainWindow = null (NEVER opened!).
  const child = new FakeChild();
  let svc2!: MobileService;
  const engine = new ChatEngine({
    isWindowOpen: () => false,
    spawn: () => child as unknown as ChildProcessWithoutNullStreams,
    prepare: async () => ({ command: "claude", bridgeArgs: [], env: {} }),
    onEvent: (terminalId, event) => svc2?.onChatEvent(terminalId, event),
  });
  t.after(() => engine.stopAll());

  // Active daemon-style chat running with an open approval BEFORE window ever opens.
  await engine.start({ terminalId: "t-mgr", agent: "claude", cwd: "/repo", sessionId: "sess-mgr-1" });
  await flush();
  child.print({
    type: "control_request",
    request_id: "req-cold-boot",
    request: { subtype: "can_use_tool", tool_name: "Edit", input: { file_path: "README.md" } },
  });
  await flush();
  assert.equal(engine.openAsks().length, 1);

  const cache = new MobileSnapshotCache({
    loadPersistedState: () => JSON.parse(fs.readFileSync(statePath, "utf8")),
  });
  const adapters = createWindowlessMobileAdapters({
    cache,
    isWindowAvailable: () => false, // mainWindow = null!
    isChatRunning: (id) => engine.isRunning(id),
    renderer: {
      managers: async () => assert.fail("renderer must not be queried when mainWindow is null"),
      workdesks: async () => assert.fail("renderer must not be queried when mainWindow is null"),
      workdeskNotes: async () => assert.fail("renderer must not be queried when mainWindow is null"),
    },
  });

  const sockets2: FakeRelaySocket[] = [];
  svc2 = new MobileService({
    dir: tmpDir,
    secrets: null,
    relay: () => ({ url: "https://relay.example" }),
    connect: (url) => {
      const s = new FakeRelaySocket(url);
      sockets2.push(s);
      return s;
    },
    managers: adapters.managers,
    workdesks: adapters.workdesks,
    workdeskNotes: adapters.workdeskNotes,
    startChat: adapters.startChat,
    configureChat: adapters.configureChat,
    chat: {
      running: (id) => engine.isRunning(id),
      busy: (id) => engine.isBusy(id),
      transcript: (id) => engine.transcriptOf(id),
      send: (id, text, attachments, opts) => engine.send(id, text, attachments ?? [], { ...opts, fromHost: true, fromPhone: true }),
      interrupt: (id) => engine.interrupt(id),
      answer: (id, requestId, decision, note) => engine.answer(id, requestId, decision, note, { source: "phone" }),
      answerQuestion: (id, requestId, answers) => engine.answerQuestion(id, requestId, answers),
      openAsks: () => engine.openAsks(),
      lastReply: (id) => engine.lastAssistantReply(id)?.text ?? null,
    },
    changed: () => {},
  });
  t.after(() => svc2.shutdown());

  // Resume immediately hydrates from state.json with zero BrowserWindow!
  await svc2.resume();
  const s2 = sockets2[0]!;
  s2.openNow();
  s2.welcome([{ id: phone.deviceId, name: "Test iPhone", online: true }]);
  await flush();

  // Phone receives workdesks on welcome + can query hello & list_asks immediately!
  const beforeHello = s2.sent.length;
  s2.deliverFromPhone(phone.deviceId, phone.command({ type: "hello" }));
  s2.deliverFromPhone(phone.deviceId, phone.command({ type: "list_asks" }));
  await flush();

  const evts = phone.readAll(
    s2.sent
      .slice(beforeHello)
      .map((raw) => JSON.parse(raw) as RelayClientFrame)
      .filter((f): f is Extract<RelayClientFrame, { t: "send" }> => f.t === "send" && f.to === phone.deviceId)
      .map((f) => f.wire as MobileWire),
  );
  const wds = evts.find((e): e is Extract<MobileEvent, { type: "workdesks" }> => e.type === "workdesks");
  const asks = evts.find((e): e is Extract<MobileEvent, { type: "asks" }> => e.type === "asks");
  assert.ok(wds && wds.workdesks.length === 2, "cold restart serves persisted workdesks");
  const mgrThread = wds.workdesks[0]!.threads.find((th) => th.terminalId === "t-mgr")!;
  assert.equal(mgrThread.running, true, "live daemon chat shows running=true");
  assert.equal(mgrThread.openAsks, 1, "pending approval counted on thread");
  assert.ok(asks && asks.asks.some((a) => a.requestId === "req-cold-boot"), "pending approval immediately visible on phone");

  // Phone settles the pending approval cleanly on cold windowless Mac!
  s2.deliverFromPhone(
    phone.deviceId,
    phone.command({
      type: "answer_approval",
      terminalId: "t-mgr",
      requestId: "req-cold-boot",
      decision: "allow_once",
      via: "tap",
    }),
  );
  await flush();
  assert.equal(engine.openAsks().length, 0);
});

// ── 5. DisposableWindowTrayController Optional Phone Status Continuity ───────

test("DisposableWindowTrayController: backward-compatible without phone fields and renders phone status cleanly when provided", () => {
  // Omitting optional phoneConnected / relayState keeps exact T4 menu & tooltip.
  const baseStatus = { pendingApprovals: 0, activeAgents: 0, windowOpen: false };
  assert.equal(formatDisposableTrayTooltip(baseStatus), "Feynest");
  const baseMenu = buildDisposableTrayMenuItems(baseStatus, {
    showWindow: () => {},
    openPendingApprovals: () => {},
    quitKeepAgents: () => {},
    quitStopAllAgents: () => {},
  });
  assert.deepEqual(
    baseMenu.map((m) => m.label ?? "---"),
    [
      "Show Feynest",
      "Pending Approvals (0)",
      "Active Agents (0)",
      "---",
      "Quit & Keep Agents Running",
      "Quit & Stop All Agents",
    ],
  );

  let tooltip = "";
  let menu: readonly TrayMenuItemSpec[] = [];
  const tray: TrayHandle = {
    setToolTip: (t) => {
      tooltip = t;
    },
    setTitle: () => {},
    setContextMenu: (items) => {
      menu = items;
    },
    onClick: () => {},
    destroy: () => {},
  };

  const ctrl = new DisposableWindowTrayController({
    enabled: true,
    platform: "darwin",
    createTray: () => tray,
    onShowWindow: () => {},
    onQuitKeepAgents: () => {},
    onQuitStopAllAgents: () => {},
  });
  ctrl.start();

  // Phone connected -> read-only menu item + tooltip suffix.
  ctrl.updateStatus({ activeAgents: 2, pendingApprovals: 1, relayState: "live", phoneConnected: true });
  assert.equal(tooltip, "Feynest — 1 pending approval, 2 active agents · Phone connected");
  const phoneItem = menu.find((m) => m.id === "phone-status");
  assert.ok(phoneItem);
  assert.equal(phoneItem.label, "Phone: Connected");
  assert.equal(phoneItem.enabled, false);

  // Phone disconnected while relay is still live -> Phone: Ready.
  ctrl.updateStatus({ pendingApprovals: 0, activeAgents: 0, phoneConnected: false, relayState: "live" });
  assert.equal(tooltip, "Feynest — Phone ready");
  assert.equal(menu.find((m) => m.id === "phone-status")?.label, "Phone: Ready");

  // Relay connecting.
  ctrl.updateStatus({ relayState: "connecting", phoneConnected: false });
  assert.equal(tooltip, "Feynest — Phone connecting");
  assert.equal(menu.find((m) => m.id === "phone-status")?.label, "Phone: Connecting…");

  // Relay off -> phone item disappears cleanly, tooltip returns to baseline.
  ctrl.updateStatus({ relayState: "off", phoneConnected: false });
  assert.equal(tooltip, "Feynest");
  assert.equal(menu.find((m) => m.id === "phone-status"), undefined);

  // Polish regression: partial updateStatus({ relayState: "off" | "error" }) clears stale "Phone: Connected".
  ctrl.updateStatus({ relayState: "live", phoneConnected: true });
  assert.equal(menu.find((m) => m.id === "phone-status")?.label, "Phone: Connected");
  ctrl.updateStatus({ relayState: "error" });
  assert.equal(menu.find((m) => m.id === "phone-status")?.label, "Phone: Error");
  assert.equal(tooltip, "Feynest — Phone error");
  ctrl.updateStatus({ relayState: "off" });
  assert.equal(menu.find((m) => m.id === "phone-status"), undefined);
  assert.equal(tooltip, "Feynest");

  ctrl.dispose();
});

// ── 6. Adversarial Review Regressions (Blockers 1, 2, 3) ─────────────────────

test("Blocker 1 Regression: headless startChat forces autoApprove=false and headless configureChat rejects auto-approval modes while allowing model/effort/plan", async () => {
  const persisted = makeSamplePersistedState();
  const cache = new MobileSnapshotCache({ loadPersistedState: () => persisted });
  cache.refreshFromState(persisted);

  // Verify persisted spec has autoApprove: true on t-codex-pty.
  assert.equal(cache.getTerminalSpec("t-codex-pty")?.autoApprove, true);

  const startedSpecs: SavedTerminalLaunchSpec[] = [];
  const configuredChanges: Array<{ terminalId: string; change: Record<string, unknown> }> = [];

  const adapters = createWindowlessMobileAdapters({
    cache,
    isWindowAvailable: () => false,
    isChatRunning: (id) => id === "t-mgr",
    renderer: {
      managers: async () => [],
      workdesks: async () => [],
      workdeskNotes: async () => [],
    },
    startHeadlessChat: async (spec) => {
      startedSpecs.push(spec);
      return { ok: true };
    },
    configureHeadlessChat: async (terminalId, change) => {
      configuredChanges.push({ terminalId, change });
      return { ok: true };
    },
  });

  // Headless startChat MUST strip autoApprove: true -> autoApprove: false!
  const startRes = await adapters.startChat("t-codex-pty");
  assert.deepEqual(startRes, { ok: true });
  assert.equal(startedSpecs.length, 1);
  assert.equal(startedSpecs[0]!.autoApprove, false);

  // Headless configureChat MUST fail closed for any automatic approval mode (modeNeedsFaceId === true).
  for (const autoMode of ["full-access", "bypassPermissions", "acceptEdits", "dontAsk", "auto"]) {
    const res = await adapters.configureChat("t-mgr", { mode: autoMode });
    assert.equal(res.ok, false, `mode=${autoMode} must be rejected while windowless`);
    if (!res.ok) {
      assert.equal(res.refusal, "failed");
      assert.match(res.detail ?? "", /window is closed/i);
    }
  }
  assert.equal(configuredChanges.length, 0, "configureHeadlessChat must not be called for auto-approval modes");

  // Safe changes (model, effort, and asking modes like plan/default/read-only) MUST still succeed while windowless!
  assert.deepEqual(await adapters.configureChat("t-mgr", { model: "claude-opus-4-7" }), { ok: true });
  assert.deepEqual(await adapters.configureChat("t-mgr", { effort: "high" }), { ok: true });
  assert.deepEqual(await adapters.configureChat("t-mgr", { mode: "plan" }), { ok: true });
  assert.deepEqual(await adapters.configureChat("t-mgr", { mode: "default" }), { ok: true });
  assert.equal(configuredChanges.length, 4);
});

test("Blocker 2 Regression: Promise.all([managers(), workdesks()]) after removing last manager, autosave source='persisted', deleted notes/workdesk leave zero ghost data, and activeCanvasId fallback works", async () => {
  const persisted = makeSamplePersistedState();
  // Test activeCanvasId fallback when activeCanvasId is missing/stale.
  const staleActiveDoc = structuredClone(persisted);
  staleActiveDoc.workspace.activeCanvasId = "non-existent-canvas";
  const extractedStale = extractMobileSnapshotFromState(staleActiveDoc);
  assert.equal(extractedStale.workdesks[0]!.active, true, "first workdesk defaults active when activeCanvasId is stale");
  assert.equal(extractedStale.workdesks[1]!.active, false);

  const cache = new MobileSnapshotCache({ loadPersistedState: () => persisted });
  cache.refreshFromState(persisted); // source === "persisted" (like after routine autosave)

  let windowOpen = true;
  let liveManagers: unknown[] = [];
  let liveWorkdesks: unknown[] = [
    {
      workdeskId: "wd-active",
      name: "App Factory",
      active: true,
      managerId: null, // Last manager was removed!
      folders: [{ folderId: "proj-1:wt-main", projectName: "tacit", isPrimary: true }],
      threads: [],
      noteCount: 0, // All notes deleted on wd-active! (wd-bg also deleted!)
    },
  ];
  let liveNotesByWd: Record<string, unknown[]> = { "wd-active": [], "wd-bg": [] };

  const adapters = createWindowlessMobileAdapters({
    cache,
    isWindowAvailable: () => windowOpen,
    renderer: {
      managers: async () => liveManagers,
      workdesks: async () => liveWorkdesks,
      workdeskNotes: async (wdId) => liveNotesByWd[wdId] ?? [],
    },
  });

  // 1. Concurrent Promise.all([managers(), workdesks()]) right after autosave (source="persisted")
  //    must return [] cleanly with zero stale manager!
  const [mgrs, wds] = await Promise.all([adapters.managers(), adapters.workdesks()]);
  assert.deepEqual(mgrs, [], "removed last manager must return [] even after refreshFromState()");
  assert.equal((wds as unknown[]).length, 1);

  // 2. Deleting all notes on wd-active & deleting wd-bg leaves zero ghost notes both while open AND after window close!
  assert.deepEqual(await adapters.workdeskNotes("wd-active"), []);
  assert.deepEqual(await adapters.workdeskNotes("wd-bg"), []);

  windowOpen = false;
  assert.deepEqual(await adapters.managers(), [], "no stale manager returns after window close");
  assert.deepEqual(await adapters.workdeskNotes("wd-active"), [], "no ghost notes on wd-active after window close");
  assert.deepEqual(await adapters.workdeskNotes("wd-bg"), [], "deleted workdesk notes pruned after window close");
});

test("Blocker 3 Regression: compound folderName sanitization strips embedded raw paths and preserves branch slashes", () => {
  const cache = new MobileSnapshotCache();
  cache.updateFromRenderer({
    workdesks: [
      {
        workdeskId: "wd-1",
        name: "Work",
        active: true,
        managerId: null,
        folders: [
          {
            folderId: "p1:w1",
            projectName: "payments",
            worktreeName: "/Users/secret/wt",
            isPrimary: false,
          },
          {
            folderId: "p2:w2",
            projectName: "/Users/secret/payments",
            worktreeName: "feat/mobile",
            isPrimary: false,
          },
        ],
        threads: [
          {
            terminalId: "t1",
            name: "Worker 1",
            type: "claude",
            chat: true,
            canChat: true,
            isManager: false,
            folderId: "p1:w1",
            folderName: "payments · /Users/secret/wt",
          },
          {
            terminalId: "t2",
            name: "Worker 2",
            type: "codex",
            chat: true,
            canChat: true,
            isManager: false,
            folderId: "p2:w2",
            folderName: "/Users/secret/payments · feat/mobile",
          },
        ],
        noteCount: 0,
      },
    ],
  });

  const wds = cache.getWorkdesks();
  assert.equal(wds[0]!.threads[0]!.folderName, "payments · wt");
  assert.equal(wds[0]!.threads[1]!.folderName, "payments · feat/mobile");
  const serialized = JSON.stringify(wds);
  assert.equal(serialized.includes("/Users/"), false);
  assert.equal(serialized.includes("secret"), false);
});

test("duplicate saved worktree paths expose one mobile folder while preserving both threads", () => {
  const raw = { version: 3, workspace: { activeCanvasId: "w", canvases: [{ id: "w", name: "Workdesk", scene: {
    projects: [{ id: "p", name: "Project", path: "/repo", worktrees: [
      { id: "main", name: "main", path: "/repo", isPrimary: true, terminals: [{ id: "t1", type: "claude", chatMode: true }] },
      { id: "duplicate", name: "main", path: "/repo/", isPrimary: true, terminals: [{ id: "t2", type: "codex", chatMode: true }] },
    ] }],
  } }] } };
  const snapshot = extractMobileSnapshotFromState(raw);
  assert.equal(snapshot.workdesks[0].folders.length, 1);
  assert.equal(snapshot.workdesks[0].threads.length, 2);
  assert.ok(snapshot.workdesks[0].threads.every(t => t.folderId === "p:main"));
});
