import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MobileBridge, type BridgeChat, type ManagerRef, type MobileBridgeDeps } from "../electron/mobile-bridge/bridge.ts";
import { judgeApproval, riskOf, transcriptConfirms } from "../electron/mobile-bridge/approval-policy.ts";
import { hmac, keyFromX963, newMacKeyPair, open, seal, x963FromKey } from "../electron/mobile-bridge/device-crypto.ts";
import { DeviceStore, memoryPersistence, type MobileState } from "../electron/mobile-bridge/device-store.ts";
import { relayConfig } from "../electron/mobile-bridge/relay-config.ts";
import { newRelayKey, relayIdFor } from "../electron/mobile-bridge/relay-identity.ts";
import {
  LOOKS_GOOD,
  MOBILE_FEATURES,
  pairInviteLink,
  parsePairInvite,
  approvalChallenge,
  modeChallenge,
  pairingReplyTranscript,
  pairingTranscript,
  type MobileCommand,
  type MobileEvent,
  type MobileWire,
} from "../shared/mobile-protocol.ts";
import type { ApprovalDecision, ChatAnswers, ChatAttachment, ChatQuestion, SettleAskResult } from "../shared/chat-events.ts";
import type { ChatTranscript, OpenAsk } from "../shared/chat-transcript.ts";

// ── The rules ─────────────────────────────────────────────────────

test("risky permissions are the ones the plan names", () => {
  assert.equal(riskOf("Bash", { command: "rm -rf build" }), "delete");
  assert.equal(riskOf("Bash", { command: "git reset --hard HEAD~3" }), "delete");
  assert.equal(riskOf("Bash", { command: "git push origin main" }), "push_main");
  assert.equal(riskOf("Bash", { command: "git push --force origin feat/x" }), "push_main");
  assert.equal(riskOf("Bash", { command: "gh pr merge 12 --squash" }), "push_main");
  assert.equal(riskOf("Bash", { command: "vercel deploy --prod" }), "deploy");
  assert.equal(riskOf("Bash", { command: "pnpm publish" }), "deploy");
  assert.equal(riskOf("Bash", { command: "curl https://api.stripe.com/v1/charges -d amount=100" }), "payment");
  assert.equal(riskOf("Bash", { command: "gh pr comment 3 --body hi" }), "message");
  assert.equal(riskOf("Read", { file_path: "/repo/.env" }), "secret");
  assert.equal(riskOf("Bash", { command: "cat .env" }), "secret");
  assert.equal(riskOf("mcp__slack__send_message", { channel: "x" }), "message");
  assert.equal(riskOf("mcp__stripe__create_refund", {}), "payment");
  assert.equal(riskOf("mcp__linear__delete_issue", {}), "delete");
  // Ordinary work is not risky.
  assert.equal(riskOf("Bash", { command: "pnpm test" }), null);
  assert.equal(riskOf("Bash", { command: "git push -u origin feat/mobile" }), null);
  assert.equal(riskOf("Edit", { file_path: "/repo/src/app.ts" }), null);
  assert.equal(riskOf("mcp__linear__list_issues", {}), null);
});

test("a spoken allow needs the confirm word and nothing that takes it back", () => {
  assert.equal(transcriptConfirms("Confirm."), true);
  assert.equal(transcriptConfirms("yes, confirm"), true);
  assert.equal(transcriptConfirms("don't confirm"), false);
  assert.equal(transcriptConfirms("do not confirm that"), false);
  assert.equal(transcriptConfirms("no wait confirm"), false);
  assert.equal(transcriptConfirms("yes"), false);
  assert.equal(transcriptConfirms("confirmed"), false);
  assert.equal(transcriptConfirms(`confirm ${"x".repeat(500)}`), false);
});

test("the phone never allows always, and a risky allow needs Face ID", () => {
  assert.deepEqual(judgeApproval({ risk: null }, { decision: "allow_always", via: "tap" }), { ok: false, refusal: "always_allow_not_from_phone" });
  assert.deepEqual(judgeApproval({ risk: "delete" }, { decision: "deny", via: "voice" }), { ok: true, decision: "deny" });
  assert.deepEqual(judgeApproval({ risk: "delete" }, { decision: "allow_once", via: "voice", voiceToken: "t", transcript: "confirm" }), { ok: false, refusal: "risky_needs_face_id" });
  assert.deepEqual(judgeApproval({ risk: "delete" }, { decision: "allow_once", via: "tap" }), { ok: false, refusal: "risky_needs_face_id" });
  assert.deepEqual(judgeApproval({ risk: null }, { decision: "allow_once", via: "voice", transcript: "confirm" }), { ok: false, refusal: "voice_token_missing" });
  assert.deepEqual(judgeApproval({ risk: null }, { decision: "allow_once", via: "voice", voiceToken: "t", transcript: "sure" }), { ok: false, refusal: "voice_confirm_word_missing" });
  assert.deepEqual(judgeApproval({ risk: null }, { decision: "allow_once", via: "tap" }), { ok: true, decision: "allow_once" });
});

// ── A phone, as the Swift app will be ─────────────────────────────

class Phone {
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
      deviceName: "Shreyansh's iPhone",
      agreeKey,
      faceIdKey,
      proof: hmac(code, pairingTranscript({ macId, deviceId: this.deviceId, agreeKey, faceIdKey })),
    };
  }

  /** CryptoKit: sharedSecretFromKeyAgreement + hkdfDerivedSymmetricKey(SHA256, salt, info, 32). */
  derive(macId: string, macAgreeKey: string): void {
    const secret = crypto.diffieHellman({ privateKey: this.agree.privateKey, publicKey: keyFromX963(macAgreeKey) });
    this.key = Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from(`${macId}\n${this.deviceId}`), Buffer.from("feynest-mobile-v1"), 32));
  }

  command(cmd: MobileCommand, at = new Date().toISOString()): MobileWire {
    this.seq += 1;
    return { kind: "cmd", from: this.deviceId, box: seal(this.key!, JSON.stringify({ v: 1, seq: this.seq, at, cmd })) };
  }

  read(wire: MobileWire): MobileEvent | null {
    if (wire.kind !== "evt" || wire.to !== this.deviceId) return null;
    const plain = open(this.key!, wire.box);
    return plain ? (JSON.parse(plain) as MobileEvent) : null;
  }

  signFaceId(message: string): string {
    return crypto.sign("sha256", Buffer.from(message), this.faceId.privateKey).toString("base64");
  }
}

function world(extra: Partial<MobileBridgeDeps> & { transcript?: ChatTranscript | null; historyTranscript?: BridgeChat["historyTranscript"] } = {}) {
  const out: MobileWire[] = [];
  const sent: Array<{ id: string; text: string; attachments?: readonly ChatAttachment[] }> = [];
  const answered: Array<{ requestId: string; decision: ApprovalDecision }> = [];
  const questionsAnswered: Array<{ requestId: string; answers: ChatAnswers | null }> = [];
  const asks: OpenAsk[] = [];
  const managers: ManagerRef[] = [
    { terminalId: "m1", workdeskId: "w1", workdeskName: "App Factory", name: "App Factory manager", agent: "claude", chat: true },
    { terminalId: "m2", workdeskId: "w2", workdeskName: "Feynest", name: "Feynest manager", agent: "codex", chat: false },
  ];
  const settle = (requestId: string): SettleAskResult => {
    const i = asks.findIndex((a) => a.requestId === requestId);
    if (i < 0) return { ok: false, reason: "gone" };
    asks.splice(i, 1);
    return { ok: true, outcome: "answered" };
  };
  const chat: BridgeChat = {
    running: (id) => id === "m1",
    busy: () => false,
    transcript: () => extra.transcript ?? null,
    ...(extra.historyTranscript ? { historyTranscript: extra.historyTranscript } : {}),
    send: (id, text, attachments) => (sent.push({ id, text, ...(attachments?.length ? { attachments } : {}) }), true),
    interrupt: () => {},
    answer: (_id, requestId, decision) => (answered.push({ requestId, decision }), settle(requestId)),
    answerQuestion: (_id, requestId, answers) => (questionsAnswered.push({ requestId, answers }), settle(requestId)),
    openAsks: () => asks,
    lastReply: () => "Done, the build is green.",
  };
  const devices = new DeviceStore(memoryPersistence(), () => ({ macId: "mac-0000-test", macKey: newMacKeyPair(), relayKey: newRelayKey(), devices: [] }));
  const live: MobileWire[] = [];
  const pushes: string[] = [];
  const forgotten: string[] = [];
  const bridge = new MobileBridge({
    devices,
    macName: () => "Studio Mac",
    managers: async () => managers,
    chat,
    send: (w, opts) => (opts?.live ? live : out).push(w),
    push: (_to, alert) => pushes.push(alert),
    forget: (id) => forgotten.push(id),
    ...extra,
  });
  return { bridge, devices, out, live, pushes, forgotten, sent, answered, questionsAnswered, asks };
}

async function paired(extra: Parameters<typeof world>[0] = {}) {
  const w = world(extra);
  const phone = new Phone();
  const { macId, code } = w.bridge.startPairing();
  await w.bridge.handleWire(phone.pairRequest(macId, code));
  const reply = w.out.pop() as Extract<MobileWire, { kind: "pair_result" }>;
  assert.equal(reply.ok, true);
  if (!reply.ok) throw new Error("not paired");
  assert.equal(reply.proof, hmac(code, pairingReplyTranscript({ macId, deviceId: phone.deviceId, macAgreeKey: reply.macAgreeKey })));
  phone.derive(macId, reply.macAgreeKey);
  return { ...w, phone, macId };
}

function events(phone: Phone, out: MobileWire[]): MobileEvent[] {
  const list = out.map((w) => phone.read(w)).filter((e): e is MobileEvent => !!e);
  out.length = 0;
  return list;
}

function approval(requestId: string, toolName: string, input: unknown): OpenAsk {
  return { key: requestId, terminalId: "m1", requestId, at: new Date().toISOString(), blocking: true, kind: "approval", approval: { requestId, toolName, input } };
}

// ── Pairing ───────────────────────────────────────────────────────

test("pairing takes the code once, and gives up after five wrong ones", async () => {
  const w = world();
  const phone = new Phone();
  const { macId, code } = w.bridge.startPairing();
  for (let i = 0; i < 4; i++) {
    await w.bridge.handleWire(phone.pairRequest(macId, "WRONG-CODE"));
    assert.deepEqual(w.out.pop(), { kind: "pair_result", deviceId: phone.deviceId, ok: false, reason: "bad_code" });
  }
  await w.bridge.handleWire(phone.pairRequest(macId, "WRONG-CODE"));
  assert.deepEqual(w.out.pop(), { kind: "pair_result", deviceId: phone.deviceId, ok: false, reason: "too_many_tries" });
  await w.bridge.handleWire(phone.pairRequest(macId, code));
  assert.deepEqual(w.out.pop(), { kind: "pair_result", deviceId: phone.deviceId, ok: false, reason: "expired" });
  assert.equal(w.devices.list().length, 0);
  // Each refusal tells the relay to drop the phone it let in.
  assert.equal(w.forgotten.length, 6);
  assert.ok(w.forgotten.every((id) => id === phone.deviceId));
});

test("a message is dropped when it claims another device than the relay says sent it", async () => {
  const { bridge, phone, sent } = await paired();
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m1", text: "from someone else", via: "typed" }), "another-device");
  assert.equal(sent.length, 0);
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m1", text: "really me", via: "typed" }), phone.deviceId);
  assert.deepEqual(sent, [{ id: "m1", text: "really me" }]);
  const w = world();
  const { macId, code } = w.bridge.startPairing();
  await w.bridge.handleWire(new Phone().pairRequest(macId, code), "not-this-phone");
  assert.equal(w.out.length, 0);
});

test("removing a phone tells the relay to drop it", async () => {
  const { bridge, phone, forgotten } = await paired();
  assert.equal(bridge.removeDevice(phone.deviceId), true);
  assert.deepEqual(forgotten, [phone.deviceId]);
});

test("a paired phone's commands are read; anyone else's, and replays, are dropped", async () => {
  const { bridge, phone, out, sent, macId } = await paired();
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m1", text: "Ship the paywall", via: "voice" }));
  assert.deepEqual(sent, [{ id: "m1", text: "Ship the paywall" }]);
  assert.deepEqual(events(phone, out), [{ type: "result", seq: 1, ok: true }]);

  // The same box again is a replay.
  const again = phone.command({ type: "send", terminalId: "m1", text: "twice", via: "typed" });
  await bridge.handleWire(again);
  await bridge.handleWire(again);
  assert.equal(sent.length, 2);

  // A stranger with its own key, claiming the phone's id, opens nothing.
  const stranger = new Phone();
  stranger.derive(macId, newMacKeyPair().publicKey);
  await bridge.handleWire({ ...stranger.command({ type: "send", terminalId: "m1", text: "rm -rf", via: "typed" }), from: phone.deviceId });
  assert.equal(sent.length, 2);

  // An old command is dropped.
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m1", text: "late", via: "typed" }, new Date(Date.now() - 10 * 60_000).toISOString()));
  assert.equal(sent.length, 2);
});

test("the phone lists every workdesk's manager and drives only chat ones", async () => {
  const { bridge, phone, out, sent } = await paired();
  await bridge.handleWire(phone.command({ type: "list_managers" }));
  const [list] = events(phone, out);
  assert.equal(list.type, "managers");
  if (list.type !== "managers") return;
  assert.deepEqual(list.managers.map((m) => [m.name, m.chat, m.running]), [["App Factory manager", true, true], ["Feynest manager", false, false]]);
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m2", text: "hi", via: "typed" }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 2, ok: false, refusal: "not_a_chat" });
  await bridge.handleWire(phone.command({ type: "send", terminalId: "nope", text: "hi", via: "typed" }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 3, ok: false, refusal: "unknown_manager" });
  assert.equal(sent.length, 0);
});

// ── Answering by voice and by Face ID ─────────────────────────────

test("a spoken allow counts with the Mac's token and the confirm word, once", async () => {
  const { bridge, phone, out, asks, answered } = await paired();
  asks.push(approval("r1", "Bash", { command: "pnpm test" }));
  await bridge.handleWire(phone.command({ type: "prepare_voice_approval", terminalId: "m1", requestId: "r1" }));
  const [voice] = events(phone, out);
  assert.equal(voice.type, "voice_approval");
  if (voice.type !== "voice_approval") return;
  assert.equal(voice.readBack, "Run the command: pnpm test");

  await bridge.handleWire(phone.command({ type: "answer_approval", terminalId: "m1", requestId: "r1", decision: "allow_once", via: "voice", voiceToken: voice.voiceToken, transcript: "hmm, maybe" }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 2, ok: false, refusal: "voice_confirm_word_missing" });

  // The words were refused before the token was spent; ask for a fresh one anyway, as the app does.
  await bridge.handleWire(phone.command({ type: "prepare_voice_approval", terminalId: "m1", requestId: "r1" }));
  const [voice2] = events(phone, out);
  if (voice2.type !== "voice_approval") return assert.fail("no token");
  await bridge.handleWire(phone.command({ type: "answer_approval", terminalId: "m1", requestId: "r1", decision: "allow_once", via: "voice", voiceToken: voice2.voiceToken, transcript: "Confirm" }));
  assert.deepEqual(answered, [{ requestId: "r1", decision: "allow_once" }]);
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 4, ok: true });
});

test("an always-allow from the phone is refused", async () => {
  const { bridge, phone, out, asks, answered } = await paired();
  asks.push(approval("r1", "Bash", { command: "pnpm test" }));
  await bridge.handleWire(phone.command({ type: "answer_approval", terminalId: "m1", requestId: "r1", decision: "allow_always" as "allow_once", via: "tap" }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 1, ok: false, refusal: "always_allow_not_from_phone" });
  assert.equal(answered.length, 0);
});

test("a risky allow needs this phone's Face ID signature over this ask", async () => {
  const { bridge, phone, out, asks, answered, macId } = await paired();
  asks.push(approval("r9", "Bash", { command: "git push origin main" }));

  await bridge.handleWire(phone.command({ type: "prepare_voice_approval", terminalId: "m1", requestId: "r9" }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 1, ok: false, refusal: "risky_needs_face_id", detail: "push_main" });

  // A signature for another ask doesn't carry over.
  const wrong = phone.signFaceId(approvalChallenge({ macId, deviceId: phone.deviceId, terminalId: "m1", requestId: "other", seq: 2 }));
  await bridge.handleWire(phone.command({ type: "answer_approval", terminalId: "m1", requestId: "r9", decision: "allow_once", via: "tap", faceIdSignature: wrong }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 2, ok: false, refusal: "face_id_signature_bad" });

  const right = phone.signFaceId(approvalChallenge({ macId, deviceId: phone.deviceId, terminalId: "m1", requestId: "r9", seq: 3 }));
  await bridge.handleWire(phone.command({ type: "answer_approval", terminalId: "m1", requestId: "r9", decision: "allow_once", via: "tap", faceIdSignature: right }));
  assert.deepEqual(answered, [{ requestId: "r9", decision: "allow_once" }]);
});

test("a deny goes through any way, even for a risky ask", async () => {
  const { bridge, phone, out, asks, answered } = await paired();
  asks.push(approval("r2", "Bash", { command: "rm -rf /tmp/x" }));
  await bridge.handleWire(phone.command({ type: "answer_approval", terminalId: "m1", requestId: "r2", decision: "deny", via: "voice" }));
  assert.deepEqual(answered, [{ requestId: "r2", decision: "deny" }]);
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 1, ok: true });
});

test("a secret question is answered on the Mac only", async () => {
  const { bridge, phone, out, asks, questionsAnswered } = await paired();
  const q = (secret: boolean): ChatQuestion => ({ id: "q", header: "Key", question: "Which?", options: null, multiSelect: false, allowOther: true, secret });
  asks.push({ key: "s", terminalId: "m1", requestId: "s", at: "", blocking: true, kind: "question", question: { requestId: "s", questions: [q(true)] } });
  asks.push({ key: "p", terminalId: "m1", requestId: "p", at: "", blocking: true, kind: "question", question: { requestId: "p", questions: [q(false)] } });
  await bridge.handleWire(phone.command({ type: "answer_question", terminalId: "m1", requestId: "s", answers: { q: ["sk-123"] }, via: "voice" }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 1, ok: false, refusal: "secret_answer_on_mac" });
  await bridge.handleWire(phone.command({ type: "answer_question", terminalId: "m1", requestId: "p", answers: { q: ["Option B"] }, via: "voice" }));
  assert.deepEqual(questionsAnswered, [{ requestId: "p", answers: { q: ["Option B"] } }]);
});

// ── Events ────────────────────────────────────────────────────────

test("managers' replies stream in batches, asks arrive with their rules, others stay on the Mac", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { bridge, phone, out, live, pushes } = await paired();
  await bridge.refreshManagers();
  bridge.onChatEvent("m1", { kind: "text_delta", key: "b", text: "Build " });
  bridge.onChatEvent("m1", { kind: "text_delta", key: "b", text: "is green" });
  bridge.onChatEvent("worker", { kind: "text_delta", key: "x", text: "not a manager" });
  assert.equal(out.length, 0);
  t.mock.timers.tick(300);
  // Live text goes out as live, so the relay won't keep it for a phone that's away.
  assert.equal(out.length, 0);
  assert.deepEqual(events(phone, live), [{ type: "delta", terminalId: "m1", text: "Build is green" }]);

  bridge.onChatEvent("m1", { kind: "approval_request", requestId: "r", toolName: "Bash", input: { command: "vercel --prod" } });
  const [ask] = events(phone, out);
  assert.equal(ask.type, "ask");
  if (ask.type === "ask" && ask.ask.kind === "approval") {
    assert.equal(ask.ask.risk, "deploy");
    assert.deepEqual(ask.ask.allowVia, ["face_id"]);
  }

  bridge.onChatEvent("m1", { kind: "turn_ended", outcome: "success" });
  assert.deepEqual(events(phone, out), [
    { type: "reply_done", terminalId: "m1", text: "Done, the build is green." },
    { type: "turn_ended", terminalId: "m1", outcome: "success" },
  ]);
  // The ask and the finished reply each wake the phone.
  assert.deepEqual(pushes, ["approval", "reply"]);
});

test("the phone gets the whole thread with tool steps, then live updates while a turn runs", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const transcript = {
    messages: [
      { role: "user", id: "u1", text: "fix the build", at: "2026-12-20T00:00:00Z" },
      {
        role: "assistant",
        id: "a1",
        done: false,
        parts: [{ type: "tool", key: "k1", callId: "c1", name: "Bash", inputJson: "", input: { command: "pnpm test" }, status: "running", subagentSteps: 0 }],
      },
    ],
    plan: [{ text: "Run the tests", status: "active" }],
    jobs: [{ id: "j1", kind: "shell", name: "pnpm dev", state: "running" }],
  } as unknown as ChatTranscript;
  const { bridge, phone, out, live } = await paired({ transcript, tasks: () => [{ id: "t1", n: 7, title: "Fix CI", column: "working", partsDone: 1, partsTotal: 3 }] });
  await bridge.refreshManagers();
  await bridge.handleWire(phone.command({ type: "open_chat", terminalId: "m1" }));
  const thread = [...events(phone, out), ...events(phone, live)].find((e) => e.type === "thread");
  assert.ok(thread && thread.type === "thread");
  if (thread?.type !== "thread") return;
  assert.deepEqual(thread.messages.map((m) => m.role), ["user", "assistant"]);
  const tool = thread.messages[1].role === "assistant" ? thread.messages[1].parts[0] : null;
  assert.equal(tool?.type, "tool");
  assert.deepEqual(thread.activity.plan, [{ text: "Run the tests", status: "active" }]);
  assert.equal(thread.activity.jobs[0].name, "pnpm dev");
  assert.equal(thread.activity.tasks[0].n, 7);

  bridge.onChatEvent("m1", { kind: "tool_result", toolCallId: "c1", output: "ok", isError: false });
  t.mock.timers.tick(300);
  // This chat isn't busy, so the update is kept for a phone that's away rather than sent live only.
  const update = events(phone, out).find((e) => e.type === "thread_live");
  assert.ok(update && update.type === "thread_live" && update.message.id === "a1");
});

test("a photo from the phone is checked, saved and sent with the message", async () => {
  const saved: string[] = [];
  const { bridge, phone, out, sent } = await paired({
    saveAttachment: async (name) => (saved.push(name), { id: "h1", name, path: `/feynest/chat-attachments/${name}`, kind: "image" }),
  });
  await bridge.refreshManagers();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString("base64");
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m1", text: "what's this?", via: "typed", attachments: [{ name: "IMG_1", mime: "image/jpeg", data: jpeg }] }));
  assert.equal(events(phone, out).at(-1)?.type, "result");
  assert.deepEqual(saved, ["IMG_1.jpg"]);
  assert.equal(sent.at(-1)?.attachments?.[0].path, "/feynest/chat-attachments/IMG_1.jpg");
  // A "JPEG" that isn't one goes nowhere.
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m1", text: "x", via: "typed", attachments: [{ name: "x", mime: "image/jpeg", data: "AAAA" }] }));
  const refused = events(phone, out).at(-1);
  assert.ok(refused?.type === "result" && refused.ok === false);
  assert.equal(sent.length, 1);
  // A photo can go with no words; empty words with no photo can't.
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m1", text: "", via: "typed", attachments: [{ name: "IMG_2", mime: "image/jpeg", data: jpeg }] }));
  assert.equal(sent.length, 2);
  await bridge.handleWire(phone.command({ type: "send", terminalId: "m1", text: "  ", via: "typed" }));
  const empty = events(phone, out).at(-1);
  assert.ok(empty?.type === "result" && empty.ok === false);
  assert.equal(sent.length, 2);
});

test("the phone gets a picture by ref, and never by a path it names", async () => {
  const transcript = {
    messages: [{ role: "user", id: "u1", text: "", at: "", attachments: [{ name: "a.png", path: "/pics/a.png", kind: "image" }] }],
    plan: null,
    jobs: [],
  } as unknown as ChatTranscript;
  const read: string[] = [];
  const { bridge, phone, out, live } = await paired({
    transcript,
    readImage: async (p) => (read.push(p), { mime: "image/jpeg", data: Buffer.from("jpeg"), width: 10, height: 10 }),
  });
  await bridge.refreshManagers();
  await bridge.handleWire(phone.command({ type: "get_image", terminalId: "m1", ref: "att:u1:0" }));
  const got = events(phone, live).find((e) => e.type === "image");
  assert.ok(got?.type === "image" && got.ref === "att:u1:0" && got.data === Buffer.from("jpeg").toString("base64"));
  await bridge.handleWire(phone.command({ type: "get_image", terminalId: "m1", ref: "/etc/passwd" }));
  const missing = [...events(phone, live), ...events(phone, out)].find((e) => e.type === "image_missing");
  assert.ok(missing);
  assert.deepEqual(read, ["/pics/a.png"]);
});

test("the pairing QR link carries what the phone needs, and nothing that doesn't fit is accepted", () => {
  const invite = { macId: "mac-1", macName: "Studio Mac", code: "ABCD-2345", roomId: "r".repeat(43), invite: "t".repeat(32), relayUrl: "https://feynest-relay.example.workers.dev" };
  const link = pairInviteLink(invite);
  assert.ok(link.startsWith("feynest://pair?"));
  assert.deepEqual(parsePairInvite(link), invite);
  assert.equal(parsePairInvite("https://example.com/pair?m=x"), null);
  assert.equal(parsePairInvite(link.replace("https%3A%2F%2F", "http%3A%2F%2F")), null);
  assert.equal(parsePairInvite(link.replace(/t=t+/, "t=short")), null);
  assert.equal(parsePairInvite(link.replace(/r=r+/, "r=not-a-room")), null);
});

test("the relay is off until a URL is set, and the env can point at one", () => {
  assert.equal(relayConfig({ FEYNEST_RELAY_URL: "" }), null);
  assert.deepEqual(relayConfig({}), { url: "https://feynest-relay.jshreyansh34.workers.dev" });
  assert.equal(relayConfig({ FEYNEST_RELAY_URL: "http://insecure.example" }), null);
  assert.deepEqual(relayConfig({ FEYNEST_RELAY_URL: " https://relay.example/ " }), { url: "https://relay.example" });
});

test("a Mac from before relay keys gets one, keeps it, and its room is the key's hash", () => {
  const store = memoryPersistence({ macId: "mac-old", macKey: newMacKeyPair(), relaySecret: "old", devices: [] } as unknown as MobileState);
  const first = new DeviceStore(store, () => { throw new Error("unused"); });
  assert.ok(first.relayKey.publicKey.length > 80);
  const again = new DeviceStore(store, () => { throw new Error("unused"); });
  assert.equal(again.relayKey.publicKey, first.relayKey.publicKey);
  assert.equal(again.roomId, relayIdFor(first.relayKey.publicKey));
  assert.match(again.roomId, /^[A-Za-z0-9_-]{43}$/);
});

test("workdesks, scoped agent spawning, tasks, artifacts and notes travel sealed over the bridge", async () => {
  const spawned: Array<{ workdeskId: string; folderId: string; agent: string; name?: string; prompt?: string }> = [];
  const { bridge, phone, out, live } = await paired({
    workdesks: async () => [
      {
        workdeskId: "w1",
        name: "Tacit dev",
        active: true,
        managerId: "m1",
        folders: [{ folderId: "p1:wt1", projectName: "tacit", isPrimary: true }],
        threads: [
          { terminalId: "m1", workdeskId: "w1", workdeskName: "Tacit dev", name: "Manager", agent: "claude", chat: true, isManager: true, folderId: "p1:wt1", folderName: "tacit" },
          { terminalId: "w1-worker", workdeskId: "w1", workdeskName: "Tacit dev", name: "QA Worker", agent: "codex", chat: true, isManager: false, folderId: "p1:wt1", folderName: "tacit" },
        ],
        noteCount: 1,
      },
    ],
    spawnAgent: async (req) => {
      spawned.push(req);
      return {
        ok: true,
        thread: {
          terminalId: "spawned-1",
          workdeskId: req.workdeskId,
          workdeskName: "Tacit dev",
          name: req.name ?? "Codex",
          agent: req.agent,
          chat: true,
          isManager: false,
          folderId: req.folderId,
          folderName: "tacit",
        },
      };
    },
    workdeskTasks: (wd) =>
      wd === "w1"
        ? [{ id: "t1", n: 125, workdeskId: "w1", title: "Ship mobile v2", column: "working", priority: "high", kind: "build", partsDone: 2, partsTotal: 4, doneWhenTotal: 2, doneWhenChecked: 1, openRequests: 0, activeAgents: ["QA Worker"], updatedAt: "2026-12-20T12:00:00Z" }]
        : [],
    taskDetail: (wd, id) =>
      wd === "w1" && id === "t1"
        ? { id: "t1", n: 125, workdeskId: "w1", title: "Ship mobile v2", column: "working", priority: "high", kind: "build", partsDone: 2, partsTotal: 4, doneWhenTotal: 2, doneWhenChecked: 1, openRequests: 0, activeAgents: ["QA Worker"], updatedAt: "2026-12-20T12:00:00Z", body: "Full brief", leaveAlone: "", doneWhen: [], parts: [], requests: [], decisions: [], report: null, messages: [] }
        : null,
    workdeskArtifacts: async () => [
      { key: "artkey1", id: "art_mobilev2", workdeskId: "w1", title: "Mobile v2 Spec", kind: "html", version: 2, placeLabel: "tacit", hasThumbnail: true },
    ],
    artifactPreview: async (_wd, key) =>
      key === "artkey1" ? { image: { mime: "image/jpeg", data: Buffer.from("preview"), width: 460, height: 820 }, markdown: "# Spec" } : null,
    workdeskNotes: async () => [{ id: "n1", workdeskId: "w1", title: "Release", preview: "Ship soon", body: "# Release\nShip soon" }],
  });

  // list_workdesks returns folders, threads, and counts
  await bridge.handleWire(phone.command({ type: "list_workdesks" }));
  const wdEvt = events(phone, out).find((e) => e.type === "workdesks");
  assert.ok(wdEvt?.type === "workdesks" && wdEvt.workdesks.length === 1);
  assert.equal(wdEvt.workdesks[0].threads.length, 2);
  assert.equal(wdEvt.workdesks[0].taskCounts.working, 1);
  assert.equal(wdEvt.workdesks[0].artifactCount, 1);

  // spawn_agent rejects unregistered folder or unsupported agent
  await bridge.handleWire(phone.command({ type: "spawn_agent", workdeskId: "w1", folderId: "/etc", agent: "codex" }));
  const badFolder = events(phone, out).at(-1);
  assert.ok(badFolder?.type === "result" && badFolder.ok === false && badFolder.refusal === "unknown_folder");
  assert.equal(spawned.length, 0);

  // spawn_agent succeeds on registered folderId
  await bridge.handleWire(phone.command({ type: "spawn_agent", workdeskId: "w1", folderId: "p1:wt1", agent: "codex", name: "Reviewer", prompt: "Audit PR" }));
  const spawnedEvt = events(phone, out).find((e) => e.type === "agent_spawned");
  assert.ok(spawnedEvt?.type === "agent_spawned" && spawnedEvt.thread.terminalId === "spawned-1");
  assert.equal(spawned.length, 1);

  // tasks, task detail, artifacts, preview, notes all travel sealed
  await bridge.handleWire(phone.command({ type: "list_tasks", workdeskId: "w1" }));
  assert.ok(events(phone, out).some((e) => e.type === "tasks" && e.tasks.length === 1));
  await bridge.handleWire(phone.command({ type: "get_task", workdeskId: "w1", taskId: "t1" }));
  assert.ok(events(phone, out).some((e) => e.type === "task" && e.task.body === "Full brief"));
  await bridge.handleWire(phone.command({ type: "list_artifacts", workdeskId: "w1" }));
  assert.ok(events(phone, out).some((e) => e.type === "artifacts" && e.artifacts[0].id === "art_mobilev2"));
  await bridge.handleWire(phone.command({ type: "get_artifact_preview", workdeskId: "w1", key: "artkey1", theme: "dark" }));
  assert.ok(events(phone, live).some((e) => e.type === "artifact_preview" && e.markdown === "# Spec" && !!e.data));
  await bridge.handleWire(phone.command({ type: "list_notes", workdeskId: "w1" }));
  assert.ok(events(phone, out).some((e) => e.type === "notes" && e.notes[0].title === "Release"));
});

test("task ask_user requests surface as interactive multi-step chat asks and settle via answer_question or answer_task_request", async () => {
  const { taskAsksForTerminal } = await import("../electron/mobile-bridge/workdesk-data");
  const openRequests = [
    {
      id: "r1",
      kind: "decide" as const,
      by: "terminal:m1",
      byName: "OpenCode 2",
      at: "2026-12-20T18:00:00Z",
      text: "Favourite colour?",
      options: [{ label: "Blue", recommended: true }, { label: "Black" }],
    },
    {
      id: "r2",
      kind: "decide" as const,
      by: "terminal:m1",
      byName: "OpenCode 2",
      at: "2026-12-20T18:00:01Z",
      text: "Favourite sport?",
      options: [{ label: "Football" }, { label: "Tennis" }],
    },
  ];
  const tasks = [
    {
      id: "t-fav",
      n: 1,
      workdesk: "w1",
      title: "Collect basic favourites",
      body: "",
      kind: "other",
      priority: "none",
      folder: null,
      doneWhen: [],
      leaveAlone: "",
      startFrom: [],
      allowed: "",
      check: "reason",
      parts: [],
      tries: [{ id: "try1", n: 1, part: null, terminal: "m1", name: "OpenCode 2", state: "working", at: "2026-12-20T18:00:00Z" }],
      requests: openRequests,
      decisions: [],
      report: null,
      messages: [],
      files: [],
      created: "2026-12-20T18:00:00Z",
      updated: "2026-12-20T18:00:01Z",
    },
  ] as unknown as import("../shared/task").Task[];

  const answered: Array<{ workdeskId: string; taskId: string; requestId: string; text: string }> = [];
  const { bridge, phone, out, pushes } = await paired({
    taskAsks: (tid) => taskAsksForTerminal(tasks, tid),
    answerTaskRequest: async (req) => {
      answered.push(req);
      const found = tasks[0].requests.find((r) => r.id === req.requestId);
      if (found) found.answer = { text: req.text, at: "2026-12-20T18:01:00Z" };
      return { ok: true };
    },
  });
  await bridge.refreshManagers();
  await bridge.handleWire(phone.command({ type: "open_chat", terminalId: "m1" }));
  const threadEvt = events(phone, out).find((e) => e.type === "thread");
  assert.ok(threadEvt?.type === "thread");
  assert.equal(threadEvt.asks.length, 1);
  assert.equal(threadEvt.asks[0].kind, "question");
  if (threadEvt.asks[0].kind === "question") {
    assert.equal(threadEvt.asks[0].questions.length, 2);
    assert.equal(threadEvt.asks[0].questions[0].header, "T-1 · 1/2");
    assert.equal(threadEvt.asks[0].questions[1].question, "Favourite sport?");

    // Answering the grouped tray ask answers both task requests and broadcasts updated asks.
    await bridge.handleWire(
      phone.command({
        type: "answer_question",
        terminalId: "m1",
        requestId: threadEvt.asks[0].requestId,
        answers: { r1: ["Black"], r2: ["Football"] },
        via: "tap",
      }),
    );
  }
  assert.deepEqual(
    answered.map((a) => [a.requestId, a.text]),
    [
      ["r1", "Black"],
      ["r2", "Football"],
    ],
  );
  const asksAfter = [...events(phone, out)].reverse().find((e) => e.type === "asks");
  assert.ok(asksAfter?.type === "asks" && asksAfter.asks.length === 0);

  // Direct answer_task_request works for TaskDetailView and onTaskChanged pushes question notification.
  tasks[0].requests.push({
    id: "r3",
    kind: "decide",
    by: "terminal:m1",
    byName: "OpenCode 2",
    at: "2026-12-20T18:02:00Z",
    text: "Favourite country?",
    options: [{ label: "India" }, { label: "Japan" }],
  });
  bridge.onTaskChanged("w1", "t-fav", { notifyNewAsk: true });
  assert.ok(pushes.includes("question"));
  await bridge.handleWire(
    phone.command({
      type: "answer_task_request",
      workdeskId: "w1",
      taskId: "t-fav",
      requestId: "r3",
      text: "Japan",
      via: "tap",
    }),
  );
  assert.equal(answered.at(-1)?.requestId, "r3");
  assert.equal(answered.at(-1)?.text, "Japan");
});

test("a mode that does more by itself needs this phone's Face ID over that mode, on that chat", async () => {
  const changes: unknown[] = [];
  const transcript = {
    messages: [],
    capabilities: { models: [], modes: [{ id: "plan", label: "Plan" }, { id: "full-access", label: "Full access" }] },
    settings: { model: null, effort: null, mode: "plan" },
  };
  const { bridge, phone, out, macId } = await paired({ configureChat: async (_id, c) => (changes.push(c), { ok: true }) });
  (bridge as unknown as { deps: { chat: { transcript: () => unknown; running: () => boolean } } }).deps.chat.transcript = () => transcript;
  (bridge as unknown as { deps: { chat: { running: () => boolean } } }).deps.chat.running = () => true;
  const last = () => events(phone, out).filter((e) => e.type === "result").at(-1);
  const sign = (mode: string, terminalId: string, seq: number) => phone.signFaceId(modeChallenge({ macId, deviceId: phone.deviceId, terminalId, mode, seq }));

  await bridge.handleWire(phone.command({ type: "configure_chat", terminalId: "m1", mode: "full-access" }));
  assert.deepEqual(last(), { type: "result", seq: 1, ok: false, refusal: "face_id_signature_bad" });
  await bridge.handleWire(phone.command({ type: "configure_chat", terminalId: "m1", mode: "full-access", faceIdSignature: sign("full-access", "m2", 2) }));
  assert.deepEqual(last(), { type: "result", seq: 2, ok: false, refusal: "face_id_signature_bad" });
  await bridge.handleWire(phone.command({ type: "configure_chat", terminalId: "m1", mode: "bypassPermissions", faceIdSignature: sign("bypassPermissions", "m1", 3) }));
  assert.deepEqual(last(), { type: "result", seq: 3, ok: false, refusal: "malformed" }, "only what the agent offers");
  assert.deepEqual(changes, []);
  await bridge.handleWire(phone.command({ type: "configure_chat", terminalId: "m1", mode: "full-access", faceIdSignature: sign("full-access", "m1", 4) }));
  await bridge.handleWire(phone.command({ type: "configure_chat", terminalId: "m1", mode: "plan" }));
  assert.deepEqual(changes, [{ mode: "full-access" }, { mode: "plan" }]);
});

test("taskAsksForTerminal never emits MobileQuestionAsk or fake Go ahead/Don't for allow or stuck, while preserving decide, approve, and check", async () => {
  const { taskAsksForTerminal, toMobileTaskDetail } = await import("../electron/mobile-bridge/workdesk-data");
  assert.ok(MOBILE_FEATURES.includes("task_ask_kinds"));

  const task = {
    id: "t-143",
    n: 143,
    workdesk: "w1",
    title: "Notice Fixer worker run",
    body: "",
    kind: "bug",
    priority: "high",
    folder: null,
    doneWhen: [],
    leaveAlone: "",
    startFrom: [],
    allowed: "",
    check: "reason",
    parts: [],
    wait: "next",
    closed: null,
    seen: true,
    tries: [
      {
        id: "try-worker",
        n: 1,
        part: null,
        terminal: "w-claude",
        name: "Notice Fixer",
        state: "paused",
        at: "2026-12-27T05:00:00Z",
        by: "terminal:m1",
      },
    ],
    requests: [
      {
        id: "req-allow",
        kind: "allow",
        try: "try-worker",
        by: "terminal:w-claude",
        byName: "Notice Fixer",
        at: "2026-12-27T05:01:00Z",
        text: "Wants your permission in its terminal",
      },
      {
        id: "req-stuck",
        kind: "stuck",
        try: "try-worker",
        by: "feynest",
        byName: "Notice Fixer",
        at: "2026-12-27T05:02:00Z",
        text: "It stopped without saying it finished",
        why: "Turn ended without calling finish_task",
        said: "I updated the file and ran tests.",
      },
    ],
    decisions: [],
    report: null,
    messages: [],
    files: [],
    history: [],
    suggestion: null,
    landed: null,
    madeFrom: null,
    ledTo: [],
    created: "2026-12-27T05:00:00Z",
    updated: "2026-12-27T05:02:00Z",
    rev: 1,
    revs: {},
  } as unknown as import("../shared/task").Task;

  // Neither the worker nor its spawning manager receives fake MobileQuestionAsk cards for allow or stuck.
  assert.deepEqual(taskAsksForTerminal([task], "w-claude"), []);
  assert.deepEqual(taskAsksForTerminal([task], "m1"), []);

  // Task detail preserves allow & stuck requests with terminalId and said metadata for honest Mobile UI.
  const detail = toMobileTaskDetail(task);
  assert.equal(detail.openRequests, 2);
  assert.equal(detail.requests.length, 2);
  assert.equal(detail.requests[0].kind, "allow");
  assert.equal(detail.requests[0].terminalId, "w-claude");
  assert.equal(detail.requests[1].kind, "stuck");
  assert.equal(detail.requests[1].terminalId, "w-claude");
  assert.equal(detail.requests[1].said, "I updated the file and ran tests.");

  // Adding decide, approve, and check requests surfaces ONLY those three kinds.
  task.requests.push(
    {
      id: "req-decide",
      kind: "decide",
      try: "try-worker",
      by: "terminal:w-claude",
      byName: "Notice Fixer",
      at: "2026-12-27T05:03:00Z",
      text: "Which layout?",
      options: [{ label: "Compact", recommended: true }, { label: "Spacious" }],
    },
    {
      id: "req-approve",
      kind: "approve",
      try: "try-worker",
      by: "terminal:w-claude",
      byName: "Notice Fixer",
      at: "2026-12-27T05:04:00Z",
      text: "Delete legacy cache file?",
    },
    {
      id: "req-check",
      kind: "check",
      try: "try-worker",
      by: "terminal:w-claude",
      byName: "Notice Fixer",
      at: "2026-12-27T05:05:00Z",
      text: "Finished notice cleanup",
    },
  );

  const asks = taskAsksForTerminal([task], "w-claude");
  assert.equal(asks.length, 1);
  assert.deepEqual(
    asks[0].questions.map((q) => q.id),
    ["req-decide", "req-approve", "req-check"],
  );
  assert.deepEqual(asks[0].questions[0].options, [{ label: "Compact", recommended: true }, { label: "Spacious" }]);
  assert.equal(asks[0].questions[0].kind, "question");
  assert.deepEqual(asks[0].questions[1].options, [{ label: "Go ahead", recommended: true }, { label: "Don't" }]);
  assert.equal(asks[0].questions[1].kind, "question");
  assert.deepEqual(asks[0].questions[2].options, [{ label: LOOKS_GOOD, recommended: true }]);
  assert.equal(asks[0].questions[2].kind, "check");
});

test("chat-mode worker approval_request routes as a real MobileApprovalAsk with Face ID enforcement and zero fake task asks", async () => {
  const { taskAsksForTerminal } = await import("../electron/mobile-bridge/workdesk-data");
  const tasks = [
    {
      id: "t-allow-chat",
      n: 144,
      workdesk: "w1",
      title: "Fix worker chat approvals",
      body: "",
      kind: "bug",
      priority: "high",
      folder: null,
      doneWhen: [],
      leaveAlone: "",
      startFrom: [],
      allowed: "",
      check: "reason",
      parts: [],
      wait: "next",
      closed: null,
      seen: true,
      tries: [{ id: "try-w1", n: 1, part: null, terminal: "w-chat", name: "Notice Fixer", state: "paused", at: "2026-12-27T05:00:00Z", by: "terminal:m1" }],
      requests: [{ id: "req-allow-1", kind: "allow", try: "try-w1", by: "terminal:w-chat", byName: "Notice Fixer", at: "2026-12-27T05:01:00Z", text: "Wants permission" }],
      decisions: [],
      report: null,
      messages: [],
      files: [],
      history: [],
      suggestion: null,
      landed: null,
      madeFrom: null,
      ledTo: [],
      created: "2026-12-27T05:00:00Z",
      updated: "2026-12-27T05:01:00Z",
      rev: 1,
      revs: {},
    },
  ] as unknown as import("../shared/task").Task[];

  const { bridge, phone, out, asks, answered, macId } = await paired({
    workdesks: async () => [
      {
        workdeskId: "w1",
        name: "Tacit dev",
        active: true,
        managerId: "m1",
        folders: [{ folderId: "f1", projectName: "tacit", isPrimary: true }],
        threads: [
          { terminalId: "m1", workdeskId: "w1", workdeskName: "Tacit dev", name: "Manager", agent: "claude", chat: true, isManager: true },
          { terminalId: "w-chat", workdeskId: "w1", workdeskName: "Tacit dev", name: "Notice Fixer", agent: "claude", chat: true, isManager: false, parentTerminalId: "m1", origin: "agent" },
        ],
        noteCount: 0,
      },
    ],
    taskAsks: (tid) => taskAsksForTerminal(tasks, tid),
  });

  asks.push({
    key: "w-chat:req-perm",
    terminalId: "w-chat",
    requestId: "req-perm",
    at: "2026-12-27T05:01:00Z",
    blocking: true,
    kind: "approval",
    approval: { requestId: "req-perm", toolName: "Bash", input: { command: "rm -rf build" } },
  });

  await bridge.handleWire(phone.command({ type: "list_asks" }));
  const asksEvt = events(phone, out).find((e) => e.type === "asks");
  assert.ok(asksEvt?.type === "asks");
  assert.equal(asksEvt.asks.length, 1, "only the real worker chat approval is emitted; no fake task question asks");
  assert.equal(asksEvt.asks[0].kind, "approval");
  assert.equal(asksEvt.asks[0].terminalId, "w-chat");
  if (asksEvt.asks[0].kind === "approval") {
    assert.equal(asksEvt.asks[0].risk, "delete");
    assert.deepEqual(asksEvt.asks[0].allowVia, ["face_id"]);
  }

  // Attempting to allow the risky worker approval without Face ID is refused.
  await bridge.handleWire(phone.command({ type: "answer_approval", terminalId: "w-chat", requestId: "req-perm", decision: "allow_once", via: "tap" }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 2, ok: false, refusal: "risky_needs_face_id" });
  assert.equal(answered.length, 0);

  // Signing with Face ID over the worker's terminalId & requestId settles the real live approval.
  const sig = phone.signFaceId(approvalChallenge({ macId, deviceId: phone.deviceId, terminalId: "w-chat", requestId: "req-perm", seq: 3 }));
  await bridge.handleWire(phone.command({ type: "answer_approval", terminalId: "w-chat", requestId: "req-perm", decision: "allow_once", via: "tap", faceIdSignature: sig }));
  assert.deepEqual(events(phone, out).at(-1), { type: "result", seq: 3, ok: true });
  assert.deepEqual(answered, [{ requestId: "req-perm", decision: "allow_once" }]);
});

// ── What waits, sending twice, and reactions (T-147) ──────────────

test("a message is taken once by its id, and can be for after this turn", async () => {
  const calls: unknown[][] = [];
  const taken = new Set<string>();
  const saved: string[] = [];
  const { bridge, phone, out } = await paired({
    chat: {
      running: () => true,
      busy: () => true,
      transcript: () => null,
      send: (...args) => (calls.push(args), args[3]?.id && taken.add(args[3].id), true),
      accepted: (_id, id) => taken.has(id),
      interrupt: () => assert.fail("sending never stops the turn"),
      answer: () => ({ ok: false, reason: "gone" }),
      answerQuestion: () => ({ ok: false, reason: "gone" }),
      openAsks: () => [],
      lastReply: () => "",
    },
    saveAttachment: async (name) => (saved.push(name), { id: "h1", name, path: `/held/${name}`, kind: "image" }),
  });
  await bridge.refreshManagers();
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString("base64");
  const send: MobileCommand = { type: "send", terminalId: "m1", text: "next", via: "typed", id: "local-1", when: "after", attachments: [{ name: "a", mime: "image/jpeg", data: jpeg }] };
  await bridge.handleWire(phone.command(send));
  await bridge.handleWire(phone.command(send));
  const results = events(phone, out).filter((e) => e.type === "result");
  assert.deepEqual(results.map((r) => r.type === "result" && r.ok), [true, true], "the second is answered, not refused");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][3], { id: "local-1", when: "after" });
  assert.equal(saved.length, 1, "its photo isn't saved twice");
  await bridge.handleWire(phone.command({ ...send, id: "../x" }));
  await bridge.handleWire(phone.command({ ...send, id: "local-2", when: "now" as "after" }));
  assert.ok(events(phone, out).filter((e) => e.type === "result").every((e) => e.type === "result" && !e.ok));
  assert.equal(calls.length, 1);
});

test("the phone changes what waits and reacts, only with what the Mac understands", async () => {
  const calls: string[] = [];
  const note = (name: string) => (_id: string, id: string, x?: unknown) => (calls.push([name, id, x].filter((v) => v !== undefined).join(" ")), id !== "gone-1");
  const { bridge, phone, out } = await paired({
    chat: {
      running: () => true,
      busy: () => true,
      transcript: () => null,
      send: () => true,
      sendQueued: note("send"),
      removeQueued: note("remove"),
      editQueued: note("edit"),
      react: note("react") as BridgeChat["react"],
      interrupt: () => {},
      answer: () => ({ ok: false, reason: "gone" }),
      answerQuestion: () => ({ ok: false, reason: "gone" }),
      openAsks: () => [],
      lastReply: () => "",
    },
  });
  await bridge.refreshManagers();
  const tryIt = async (cmd: unknown) => {
    await bridge.handleWire(phone.command(cmd as MobileCommand));
    const r = events(phone, out).find((e) => e.type === "result");
    return r?.type === "result" && (r.ok ? "ok" : r.refusal);
  };
  const q = { type: "queue_change", terminalId: "m1", messageId: "msg-1" };
  assert.equal(await tryIt({ ...q, action: "send" }), "ok");
  assert.equal(await tryIt({ ...q, action: "remove" }), "ok");
  assert.equal(await tryIt({ ...q, action: "edit", text: "better" }), "ok");
  assert.equal(await tryIt({ type: "react", terminalId: "m1", messageId: "a1", emoji: "👍" }), "ok");
  assert.equal(await tryIt({ type: "react", terminalId: "m1", messageId: "a1", emoji: "🔥" }), "ok");
  assert.equal(await tryIt({ type: "react", terminalId: "m1", messageId: "a1", emoji: null }), "ok");
  assert.deepEqual(calls, ["send msg-1", "remove msg-1", "edit msg-1 better", "react a1 👍", "react a1 🔥", "react a1 "]);
  calls.length = 0;
  assert.equal(await tryIt({ ...q, action: "clear" }), "malformed");
  assert.equal(await tryIt({ ...q, action: "edit" }), "malformed");
  assert.equal(await tryIt({ ...q, action: "edit", text: "x".repeat(200_000) }), "too_long");
  assert.equal(await tryIt({ type: "react", terminalId: "m1", messageId: "a1", emoji: "🚀" }), "malformed");
  assert.equal(await tryIt({ type: "react", terminalId: "m2", messageId: "a1", emoji: "👍" }), "not_a_chat");
  assert.equal(await tryIt({ ...q, terminalId: "zz", action: "send" }), "unknown_manager");
  assert.deepEqual(calls, []);
  assert.equal(await tryIt({ ...q, messageId: "gone-1", action: "send" }), "failed", "already gone is said, not hidden");
});

test("the line, a message handed back and reactions reach the phone", async () => {
  const item = { id: "msg-1", text: "later", at: "2026-12-27T10:00:00Z", when: "after" as const };
  const transcript = { messages: [], plan: null, jobs: [], queue: { items: [item], paused: "stopped" } } as unknown as ChatTranscript;
  const { bridge, phone, out, live } = await paired({ transcript });
  await bridge.refreshManagers();
  await bridge.handleWire(phone.command({ type: "open_chat", terminalId: "m1" }));
  const opened = events(phone, out).concat(events(phone, live)).find((e) => e.type === "chat_queue");
  assert.deepEqual(opened, { type: "chat_queue", terminalId: "m1", queue: { items: [item], paused: "stopped" } });
  bridge.onChatEvent("m1", { kind: "queue", queue: { items: [] } });
  bridge.onChatEvent("m1", { kind: "message_returned", id: "msg-1" });
  bridge.onChatEvent("m1", { kind: "reaction", messageId: "a1", by: "agent", emoji: "👀" });
  const told = events(phone, out).concat(events(phone, live)).filter((e) => ["chat_queue", "message_returned", "reaction"].includes(e.type));
  assert.deepEqual(told, [
    { type: "chat_queue", terminalId: "m1", queue: { items: [] } },
    { type: "message_returned", terminalId: "m1", messageId: "msg-1" },
    { type: "reaction", terminalId: "m1", messageId: "a1", by: "agent", emoji: "👀" },
  ]);
});

test("sealed history commands page every earlier message, validate scope and enforce grants", async () => {
  const messages = Array.from({ length: 301 }, (_, i) => ({ role: "user" as const, id: `u${i}`, text: `message ${i}`, at: "2027-01-01T00:00:00Z" }));
  const transcript = { messages, jobs: [], plan: null, queue: { items: [] } } as unknown as ChatTranscript;
  transcript.messages[0] = { ...messages[0], attachments: [{ id: "image-0", name: "old.jpg", path: "/private/history/old.jpg", kind: "image" }] };
  let imageRead = "";
  let continues = 0;
  let listed = 0;
  const w = await paired({
    transcript: { ...transcript, messages: transcript.messages.slice(-40) },
    historyTranscript: async () => transcript,
    readImage: async file => { imageRead = file; return { mime: "image/jpeg", data: Buffer.from([0xff, 0xd8, 0xff]) }; },
    workdesks: async () => [{ workdeskId: "w1", name: "Project", active: true, managerId: "m1", noteCount: 0,
      folders: [{ folderId: "p:main", projectName: "Project", isPrimary: true }, { folderId: "p:main", projectName: "Project", isPrimary: true }], threads: [], }],
    history: {
      list: async (_id, offset, limit) => { listed++; return { entries: [], total: 0, hasMore: false }; },
      open: async (_id, key) => key === "codex:s1" ? transcript : null,
      continue: async () => { continues++; return { ok: true, thread: { terminalId: "continued", workdeskId: "w1", workdeskName: "Project", name: "Continued", agent: "codex", chat: true } }; },
    },
  });
  events(w.phone, w.out);
  assert.equal((await w.bridge.workdeskList())[0].folders.length, 1);
  await w.bridge.handleWire(w.phone.command({ type: "open_chat", terminalId: "m1" }));
  const opened = events(w.phone, w.out).find(e => e.type === "thread");
  assert.ok(opened?.type === "thread");
  assert.equal(opened.hasMore, true);
  const ids = opened.messages.map(m => m.id);
  let before = opened.nextBefore!;
  while (before > 0) {
    await w.bridge.handleWire(w.phone.command({ type: "load_older_messages", terminalId: "m1", before, limit: 40 }));
    const page = events(w.phone, w.out).find(e => e.type === "older_messages");
    assert.ok(page?.type === "older_messages");
    assert.ok(page.nextBefore < before);
    ids.unshift(...page.messages.map(m => m.id));
    before = page.nextBefore;
  }
  assert.deepEqual(ids, messages.map(m => m.id));
  await w.bridge.handleWire(w.phone.command({ type: "get_image", terminalId: "m1", ref: "att:u0:0" }));
  assert.equal(imageRead, "/private/history/old.jpg", "older images resolve through disk history after live eviction");
  assert.ok(events(w.phone, w.live).some(e => e.type === "image"));
  await w.bridge.handleWire(w.phone.command({ type: "load_older_messages", terminalId: "m1", before: -1 }));
  assert.ok(events(w.phone, w.out).some(e => e.type === "result" && !e.ok && e.refusal === "malformed"));
  await w.bridge.handleWire(w.phone.command({ type: "list_past_sessions", workdeskId: "unknown" }));
  assert.equal(listed, 0);
  assert.ok(events(w.phone, w.out).some(e => e.type === "result" && !e.ok && e.refusal === "unknown_workdesk"));
  await w.bridge.handleWire(w.phone.command({ type: "list_past_sessions", workdeskId: "w1", offset: 0, limit: 20 }));
  assert.ok(events(w.phone, w.out).some(e => e.type === "past_sessions"));
  assert.equal(listed, 1);
  await w.bridge.handleWire(w.phone.command({ type: "open_past_session", workdeskId: "w1", sessionKey: "codex:s1" }));
  assert.ok(events(w.phone, w.out).some(e => e.type === "past_session" && e.hasMore && e.nextBefore === 261));
  w.bridge.setGrants(w.phone.deviceId, ["view"]);
  await w.bridge.handleWire(w.phone.command({ type: "continue_past_session", workdeskId: "w1", sessionKey: "codex:s1" }));
  assert.equal(continues, 0);
  assert.ok(events(w.phone, w.out).some(e => e.type === "result" && !e.ok && e.refusal === "not_granted"));
  w.bridge.setGrants(w.phone.deviceId, ["view", "drive"]);
  await w.bridge.handleWire(w.phone.command({ type: "continue_past_session", workdeskId: "w1", sessionKey: "codex:s1" }));
  assert.equal(continues, 1);
  assert.ok(events(w.phone, w.out).some(e => e.type === "agent_spawned" && e.thread.terminalId === "continued"));
});
