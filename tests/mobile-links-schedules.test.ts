import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MobileBridge, type BridgeChat, type WorkdeskRef } from "../electron/mobile-bridge/bridge.ts";
import { hmac as macHmac, keyFromX963, newMacKeyPair, open, seal, x963FromKey } from "../electron/mobile-bridge/device-crypto.ts";
import { DeviceStore, memoryPersistence } from "../electron/mobile-bridge/device-store.ts";
import { newRelayKey } from "../electron/mobile-bridge/relay-identity.ts";
import {
  toMobileScheduleDetail,
  toMobileScheduleSummary,
  toMobileTaskDetail,
  toMobileWorkdeskLink,
  toMobileWorkdeskLinkMessage,
  toMobileWorkdeskLinkTarget,
} from "../electron/mobile-bridge/workdesk-data.ts";
import type { MobileWire } from "../shared/mobile-protocol.ts";
import type { ScheduleDefinition, ScheduleRun } from "../shared/schedules.ts";
import type { Task } from "../shared/task.ts";
import type { WorkdeskLinkTarget, WorkdeskLinkView, WorkdeskMessageCard } from "../shared/workdesk-links.ts";
import type { PhoneKeys } from "../mobile/app/src/link/keys.ts";
import { MacLink } from "../mobile/app/src/link/macLink.ts";
import { MultiHostManager } from "../mobile/app/src/link/multiHostManager.ts";
import type { Socket } from "../mobile/app/src/link/relay.ts";

const b64url = (b: Buffer) => b.toString("base64url");

class NodePhoneKeys implements PhoneKeys {
  readonly relay = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly agree = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly faceId = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly sessions = new Map<string, Buffer>();
  stored: string | null = null;
  seqs = new Map<string, number>();

  deviceId() {
    return b64url(crypto.createHash("sha256").update(this.relay.publicKey.export({ type: "spki", format: "der" })).digest());
  }
  relayPublicKey() {
    return b64url(this.relay.publicKey.export({ type: "spki", format: "der" }));
  }
  relaySign(message: string) {
    return b64url(crypto.sign("sha256", Buffer.from(message), { key: this.relay.privateKey, dsaEncoding: "ieee-p1363" }));
  }
  agreePublicKey() {
    return x963FromKey(this.agree.publicKey);
  }
  faceIdPublicKey() {
    return x963FromKey(this.faceId.publicKey);
  }
  async signWithFaceId(message: string) {
    return crypto.sign("sha256", Buffer.from(message), this.faceId.privateKey).toString("base64");
  }
  openSession(macId: string, macAgreeKey: string) {
    try {
      const secret = crypto.diffieHellman({ privateKey: this.agree.privateKey, publicKey: keyFromX963(macAgreeKey) });
      this.sessions.set(
        macId,
        Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId()}`), Buffer.from("feynest-mobile-v1"), 32)),
      );
      return true;
    } catch {
      return false;
    }
  }
  closeSession(macId: string) {
    this.sessions.delete(macId);
  }
  seal(macId: string, plaintext: string) {
    return seal(this.sessions.get(macId)!, plaintext);
  }
  open(macId: string, box: { iv: string; ct: string }) {
    const key = this.sessions.get(macId);
    return key ? open(key, box) : null;
  }
  hmac(code: string, message: string) {
    return macHmac(code, message);
  }
  pairedMac() {
    return this.stored;
  }
  setPairedMac(json: string) {
    this.stored = json;
  }
  clearPairedMac() {
    this.stored = null;
  }
  nextSeq(macId: string) {
    const n = (this.seqs.get(macId) ?? 0) + 1;
    this.seqs.set(macId, n);
    return n;
  }
  resetSeq(macId: string) {
    this.seqs.set(macId, 0);
  }
}

const timers = {
  setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms).unref(),
  clearTimer: (t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

function makeEmptyChat(): BridgeChat {
  return {
    running: () => true,
    busy: () => false,
    transcript: () => null,
    send: () => true,
    interrupt: () => {},
    answer: () => ({ ok: false, reason: "gone" }),
    answerQuestion: () => ({ ok: false, reason: "gone" }),
    openAsks: () => [],
    lastReply: () => null,
  };
}

function makeRoomPair(bridge: MobileBridge) {
  let activeSock: Socket | null = null;
  const sendFromBridge = (wire: MobileWire) => {
    activeSock?.onmessage?.({ data: JSON.stringify({ t: "recv", from: "mac", wire, at: Date.now() }) });
  };

  const connectPhone = (_url: string): Socket => {
    let devId = "";
    const sock: Socket = {
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
      send(text) {
        if (text === "ping") return;
        const frame = JSON.parse(text) as Record<string, unknown>;
        if (frame.t === "hello") {
          const spki = Buffer.from(String(frame.key), "base64url");
          devId = crypto.createHash("sha256").update(spki).digest("base64url");
          queueMicrotask(() => {
            sock.onmessage?.({ data: JSON.stringify({ t: "welcome", v: 1, role: "device", id: devId, macOnline: true }) });
          });
        } else if (frame.t === "send") {
          void bridge.handleWire(frame.wire as MobileWire, devId);
        }
      },
      close() {
        if (activeSock === sock) activeSock = null;
      },
    };
    activeSock = sock;
    queueMicrotask(() => sock.onopen?.());
    return sock;
  };

  return { sendFromBridge, connectPhone };
}

async function flush(ms = 35): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

test("workdesk-data mappers never leak raw host paths and preserve verifier/then/madeFrom", () => {
  const def: ScheduleDefinition = {
    id: "sched-1",
    workdeskId: "wd-dev",
    hostId: "self",
    title: "Nightly security scan",
    prompt: "Check dependencies for critical CVEs.",
    cron: "0 9 * * *",
    timezone: "Asia/Kolkata",
    folder: "/Users/alice/secret/projects/feynest-repo",
    agent: { cli: "claude", model: "claude-opus-4-7" },
    enabled: true,
    workspaceMode: "read_only",
    permissionProfile: "read_only_report",
    timeoutMs: 900_000,
    overlapPolicy: "skip",
    maxConsecutiveFailures: 3,
    consecutiveFailures: 0,
    boardRule: "quiet_unless_findings",
    nextRunAt: 1_800_000_000_000,
    lastRunAt: 1_799_900_000_000,
    lastRunStatus: "clean",
    createdAt: 1_799_000_000_000,
    updatedAt: 1_799_900_000_000,
  };
  const run: ScheduleRun = {
    id: "run-1",
    scheduleId: "sched-1",
    workdeskId: "wd-dev",
    hostId: "self",
    trigger: "cron",
    startedAt: 1_799_900_000_000,
    finishedAt: 1_799_900_012_000,
    durationMs: 12_000,
    status: "clean",
    report: { summary: "No critical issues found.", findings: ["0 high CVEs"] },
    logPath: "/Users/alice/.feynest/schedules/wd-dev/sched-1/runs/run-1.log",
  };

  const summary = toMobileScheduleSummary(def);
  assert.equal(summary.folderName, "feynest-repo");
  assert.equal(JSON.stringify(summary).includes("/Users/alice"), false);

  const detail = toMobileScheduleDetail(def, [run]);
  assert.equal(detail.runs.length, 1);
  assert.equal(detail.runs[0].hasLog, true);
  assert.equal(JSON.stringify(detail).includes("/Users/alice"), false);
  assert.equal(JSON.stringify(detail).includes("logPath"), false);

  const task: Task = {
    id: "t-12",
    n: 12,
    workdesk: "wd-dev",
    title: "Ship release",
    body: "Ship v0.61",
    kind: "build",
    priority: "medium",
    folder: null,
    doneWhen: [{ id: "dw-1", text: "Build green" }],
    leaveAlone: "",
    startFrom: [],
    allowed: "",
    check: "reason",
    parts: [],
    wait: "next",
    closed: null,
    seen: true,
    tries: [],
    requests: [],
    decisions: [],
    messages: [],
    files: [],
    history: [],
    suggestion: null,
    landed: null,
    ledTo: [],
    created: "2026-12-22T10:00:00.000Z",
    updated: "2026-12-22T11:01:00.000Z",
    rev: 1,
    revs: {},
    report: {
      at: "2026-12-22T11:00:00.000Z",
      try: "try-1",
      by: "terminal:1",
      byName: "Claude",
      summary: "Built and tested.",
      facts: [],
      files: [],
      reasons: [],
      verifier: {
        cli: "codex",
        label: "Codex",
        summary: "Verified dist build and 12 unit tests.",
        passed: true,
        at: "2026-12-22T11:01:00.000Z",
        crossVendor: true,
      },
    },
    madeFrom: {
      kind: "task",
      label: "T-4 Prepare launch",
      target: "t-4",
      hostId: "self",
      workdeskId: "wd-mkt",
      workdeskName: "Content Factory",
      taskId: "t-4",
    },
    then: [
      {
        id: "clause-1",
        target: { hostId: "self", workdeskId: "wd-mkt", workdeskName: "Content Factory" },
        title: "Announce v0.61",
        trigger: "on_done",
        policy: "ask",
        outcome: "pending_approval",
        outcomeReason: "Waiting for your approval.",
      } as Task["then"] extends Array<infer U> ? U : never,
    ],
  };

  const mTask = toMobileTaskDetail(task);
  assert.equal(mTask.report?.verifier?.label, "Codex");
  assert.equal(mTask.report?.verifier?.passed, true);
  assert.equal(mTask.madeFrom?.workdeskName, "Content Factory");
  assert.equal(mTask.then?.[0].outcome, "pending_approval");
  assert.equal(mTask.then?.[0].targetWorkdeskName, "Content Factory");

  const linkView: WorkdeskLinkView = {
    id: "link-1",
    link: {
      id: "link-1",
      a: { hostId: "self", workdeskId: "wd-dev" },
      b: { hostId: "self", workdeskId: "wd-mkt" },
      whoCanStart: "both",
      canSend: "messages_and_followups",
      whenAsleep: "ask",
      createdAt: 100,
      updatedAt: 100,
      updatedByHost: "self",
    },
    self: { hostId: "self", workdeskId: "wd-dev" },
    partner: { hostId: "self", workdeskId: "wd-mkt" },
    partnerName: "Content Factory",
    partnerHostName: "This Mac",
    partnerStatus: "online",
    whoCanStart: "both",
    canSend: "messages_and_followups",
    whenAsleep: "ask",
    canStartFromHere: true,
    canSendFollowupsFromHere: true,
    createdAt: 100,
    updatedAt: 100,
  };
  const mLink = toMobileWorkdeskLink(linkView);
  assert.equal(mLink.partnerName, "Content Factory");
  assert.equal(mLink.whoCanStart, "both");

  const target: WorkdeskLinkTarget = {
    address: { hostId: "self", workdeskId: "wd-mkt" },
    name: "Content Factory",
    hostName: "This Mac",
    status: "online",
    linked: true,
    linkId: "link-1",
  };
  assert.equal(toMobileWorkdeskLinkTarget(target).linked, true);

  const card: WorkdeskMessageCard = {
    id: "msg-1",
    linkId: "link-1",
    from: { hostId: "self", workdeskId: "wd-dev" },
    to: { hostId: "self", workdeskId: "wd-mkt" },
    fromLabel: "Tacit Dev",
    toLabel: "Content Factory",
    body: "Release v0.61 is ready.",
    attachments: [{ title: "Notes", path: "/Users/alice/private/secret.md" }],
    status: "working",
    createdAt: 100,
    updatedAt: 100,
  };
  const mCard = toMobileWorkdeskLinkMessage(card);
  assert.equal(mCard.toLabel, "Content Factory");
  assert.equal(JSON.stringify(mCard).includes("/Users/alice"), false);
});

test("MobileBridge + MacLink + MultiHostManager E2E: workdesk links, schedules, logs, and task completion", async () => {
  const devices = new DeviceStore(memoryPersistence(), () => ({
    macId: "mac-1",
    macKey: newMacKeyPair(),
    relayKey: newRelayKey(),
    devices: [],
  }));

  let links: ReturnType<typeof toMobileWorkdeskLink>[] = [];
  let linkMessages: ReturnType<typeof toMobileWorkdeskLinkMessage>[] = [];
  let scheduleEnabled = true;
  let runNowCount = 0;
  let taskCompleted: boolean | null = null;
  let resolvedThenAction: string | null = null;

  const workdesks: WorkdeskRef[] = [
    {
      workdeskId: "wd-dev",
      name: "Tacit Dev",
      active: true,
      managerId: "mgr-1",
      folders: [{ folderId: "f-1", projectName: "tacit", isPrimary: true }],
      threads: [
        {
          terminalId: "mgr-1",
          workdeskId: "wd-dev",
          workdeskName: "Tacit Dev",
          name: "Manager",
          agent: "claude",
          chat: true,
          isManager: true,
        },
      ],
      noteCount: 0,
    },
    {
      workdeskId: "wd-mkt",
      name: "Content Factory",
      active: false,
      managerId: "mgr-2",
      folders: [],
      threads: [],
      noteCount: 0,
    },
  ];

  const makeSchedule = (): ScheduleDefinition => ({
    id: "sched-comp",
    workdeskId: "wd-dev",
    hostId: "self",
    title: "Competitor check",
    prompt: "Check release notes and report findings.",
    cron: "0 9 * * 1-5",
    timezone: "Asia/Kolkata",
    folder: "/Users/dev/tacit",
    agent: { cli: "claude" },
    enabled: scheduleEnabled,
    workspaceMode: "read_only",
    permissionProfile: "read_only_report",
    timeoutMs: 900_000,
    overlapPolicy: "skip",
    maxConsecutiveFailures: 3,
    consecutiveFailures: 0,
    boardRule: "quiet_unless_findings",
    nextRunAt: Date.now() + 3_600_000,
    lastRunAt: Date.now() - 60_000,
    lastRunStatus: "clean",
    createdAt: Date.now() - 86_400_000,
    updatedAt: Date.now(),
  });

  const sampleRun: ScheduleRun = {
    id: "run-99",
    scheduleId: "sched-comp",
    workdeskId: "wd-dev",
    hostId: "self",
    trigger: "manual_run_now",
    startedAt: Date.now() - 60_000,
    finishedAt: Date.now() - 55_000,
    durationMs: 5_000,
    status: "clean",
    report: { summary: "All clear." },
    logPath: "/Users/dev/.feynest/schedules/wd-dev/sched-comp/runs/run-99.log",
  };

  let sendWire!: (wire: MobileWire) => void;
  const bridge = new MobileBridge({
    devices,
    macName: () => "Personal MacBook",
    managers: async () => workdesks[0].threads,
    workdesks: async () => workdesks,
    chat: makeEmptyChat(),
    send: (wire) => sendWire(wire),
    completeTask: async ({ done }) => {
      taskCompleted = done;
      return { ok: true };
    },
    resolveThenClause: async ({ action }) => {
      resolvedThenAction = action;
      return { ok: true };
    },
    workdeskLinks: (wdId) => ({
      links,
      targets: [
        {
          hostId: "self",
          workdeskId: wdId === "wd-dev" ? "wd-mkt" : "wd-dev",
          name: wdId === "wd-dev" ? "Content Factory" : "Tacit Dev",
          hostName: "This Mac",
          status: "online",
          linked: links.length > 0,
          ...(links[0] ? { linkId: links[0].id } : {}),
        },
      ],
      messages: linkMessages,
    }),
    createWorkdeskLink: async (req) => {
      links = [
        {
          id: "link-dev-mkt",
          partnerHostId: req.partnerHostId,
          partnerWorkdeskId: req.partnerWorkdeskId,
          partnerName: "Content Factory",
          partnerHostName: "This Mac",
          partnerStatus: "online",
          whoCanStart: req.whoCanStart ?? "both",
          canSend: req.canSend ?? "messages_and_followups",
          whenAsleep: req.whenAsleep ?? "ask",
          canStartFromHere: true,
          canSendFollowupsFromHere: true,
          createdAt: Date.now(),
        },
      ];
      return { ok: true };
    },
    updateWorkdeskLink: async (req) => {
      links = links.map((l) =>
        l.id === req.linkId
          ? {
              ...l,
              ...(req.whoCanStart ? { whoCanStart: req.whoCanStart } : {}),
              ...(req.canSend ? { canSend: req.canSend } : {}),
              ...(req.whenAsleep ? { whenAsleep: req.whenAsleep } : {}),
            }
          : l,
      );
      return { ok: true };
    },
    removeWorkdeskLink: async ({ linkId }) => {
      links = links.filter((l) => l.id !== linkId);
      linkMessages = linkMessages.filter((m) => m.linkId !== linkId);
      return { ok: true };
    },
    sendToLinkedWorkdesk: async ({ workdeskId, toHostId, toWorkdeskId, body }) => {
      linkMessages = [
        {
          id: "m-1",
          linkId: "link-dev-mkt",
          fromWorkdeskId: workdeskId,
          fromLabel: "Tacit Dev",
          toHostId,
          toWorkdeskId,
          toLabel: "Content Factory",
          body,
          status: "working",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      ];
      return { ok: true };
    },
    workdeskSchedules: (wdId) => (wdId === "wd-dev" ? [toMobileScheduleSummary(makeSchedule())] : []),
    scheduleDetail: (wdId, sid) =>
      wdId === "wd-dev" && sid === "sched-comp" ? toMobileScheduleDetail(makeSchedule(), [sampleRun]) : null,
    scheduleLog: (wdId, sid, rid) =>
      wdId === "wd-dev" && sid === "sched-comp" && rid === "run-99"
        ? { log: "A".repeat(70_000) }
        : null,
    runScheduleNow: async ({ workdeskId, scheduleId }) => {
      runNowCount += 1;
      return { ok: true, schedule: toMobileScheduleDetail(makeSchedule(), [sampleRun]) };
    },
    toggleSchedule: async ({ enabled }) => {
      scheduleEnabled = enabled;
      return { ok: true, schedule: toMobileScheduleDetail(makeSchedule(), [sampleRun]) };
    },
  });

  const pair = makeRoomPair(bridge);
  sendWire = pair.sendFromBridge;
  const { code } = bridge.startPairing();

  const keys = new NodePhoneKeys();
  const mgr = new MultiHostManager({
    keys,
    deviceName: "Shreyansh iPhone",
    pushSandbox: true,
    connect: pair.connectPhone,
    ...timers,
  });

  await mgr.pair({
    macId: "mac-1",
    macName: "Personal MacBook",
    code,
    roomId: devices.roomId,
    invite: "inv-1",
    relayUrl: "https://relay.feynest.test",
  });
  await flush(50);

  // 1. Linked workdesks: load -> create -> update -> send -> remove
  mgr.loadWorkdeskLinks("wd-dev");
  await flush();
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.loaded, true);
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.links.length, 0);
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.targets.length, 1);

  assert.equal(
    mgr.createWorkdeskLink({
      workdeskId: "wd-dev",
      partnerHostId: "self",
      partnerWorkdeskId: "wd-mkt",
      whoCanStart: "both",
    }),
    true,
  );
  await flush();
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.links.length, 1);

  mgr.updateWorkdeskLink({ workdeskId: "wd-dev", linkId: "link-dev-mkt", whenAsleep: "wake" });
  await flush();
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.links[0].whenAsleep, "wake");

  mgr.sendToLinkedWorkdesk("wd-dev", "self", "wd-mkt", "Shipped v0.61 notes.");
  await flush();
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.messages.length, 1);
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.messages[0].body, "Shipped v0.61 notes.");

  mgr.removeWorkdeskLink("wd-dev", "link-dev-mkt");
  await flush();
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.links.length, 0);
  assert.equal(mgr.getState().linksByWorkdesk["wd-dev"]?.messages.length, 0);

  // 2. Hybrid Scheduled Tasks: scoped list -> detail -> toggle -> runNow -> capped log
  mgr.loadScopeSchedules();
  await flush();
  const scoped = mgr.scopedSchedules();
  assert.equal(scoped.loaded, true);
  assert.equal(scoped.items.length, 1);
  assert.equal(scoped.items[0].title, "Competitor check");
  assert.equal(scoped.items[0].deviceName, "Personal MacBook");
  assert.equal(scoped.items.some((s) => /tidy\s+memory/i.test(s.title)), false);

  mgr.loadScheduleDetail("wd-dev", "sched-comp");
  await flush();
  assert.equal(mgr.getState().scheduleDetails["wd-dev|sched-comp"]?.schedule?.runs.length, 1);

  mgr.toggleSchedule("wd-dev", "sched-comp", false);
  await flush();
  assert.equal(mgr.getState().scheduleDetails["wd-dev|sched-comp"]?.schedule?.enabled, false);

  mgr.runScheduleNow("wd-dev", "sched-comp");
  await flush();
  assert.equal(runNowCount, 1);

  mgr.loadScheduleLog("wd-dev", "sched-comp", "run-99");
  await flush();
  const logEntry = mgr.getState().scheduleLogs["wd-dev|sched-comp|run-99"];
  assert.equal(logEntry?.loading, false);
  assert.equal(logEntry?.truncated, true);
  assert.equal(logEntry?.log?.length, 64_000);

  // 3. Task completion & Then clause resolution
  mgr.completeTask("wd-dev", "t-12", true);
  mgr.resolveThenClause("wd-dev", "t-12", "clause-1", "approve");
  await flush();
  assert.equal(taskCompleted, true);
  assert.equal(resolvedThenAction, "approve");

  mgr.disconnect();
  bridge.stop();
});

test("MobileBridge refuses create_workdesk_link without explicit userApproved: true", async () => {
  const devices = new DeviceStore(memoryPersistence(), () => ({
    macId: "mac-2",
    macKey: newMacKeyPair(),
    relayKey: newRelayKey(),
    devices: [],
  }));
  let createCalls = 0;
  let sendWire!: (wire: MobileWire) => void;
  const bridge = new MobileBridge({
    devices,
    macName: () => "Work Mac",
    managers: async () => [],
    chat: makeEmptyChat(),
    send: (wire) => sendWire(wire),
    createWorkdeskLink: async () => {
      createCalls += 1;
      return { ok: true };
    },
  });
  const pair = makeRoomPair(bridge);
  sendWire = pair.sendFromBridge;
  const { code } = bridge.startPairing();

  const keys = new NodePhoneKeys();
  const link = new MacLink({ keys, deviceName: "iPhone", pushSandbox: true, connect: pair.connectPhone, ...timers });
  await link.pair({
    macId: "mac-2",
    macName: "Work Mac",
    code,
    roomId: devices.roomId,
    invite: "inv-2",
    relayUrl: "https://relay.feynest.test",
  });
  await flush(50);

  // Send a forged command with userApproved: false directly via sealed box
  const forged = {
    v: 1,
    seq: keys.nextSeq("mac-2"),
    at: new Date().toISOString(),
    cmd: {
      type: "create_workdesk_link",
      workdeskId: "wd-a",
      partnerHostId: "self",
      partnerWorkdeskId: "wd-b",
      userApproved: false,
    },
  };
  await bridge.handleWire({ kind: "cmd", from: keys.deviceId(), box: keys.seal("mac-2", JSON.stringify(forged)) }, keys.deviceId());
  assert.equal(createCalls, 0);

  link.disconnect();
  bridge.stop();
});
