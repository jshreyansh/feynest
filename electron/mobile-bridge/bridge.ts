/**
 * Feynest on the phone, as the Mac sees it: the workdesk managers to list,
 * their chats to read and write, and their questions and permissions to
 * answer, under the rules in approval-policy.ts.
 *
 * Transport-free: it takes wire messages in and hands wire messages out, so
 * the relay (relay-client.ts) can change and the tests need no network.
 */

import { CHAT_ANSWER_LIMITS, type ApprovalDecision, type ChatAttachment, type ChatAnswers, type ChatEvent, type ChatQuestion, type SettleAskResult } from "../../shared/chat-events";
import type { ChatTranscript, OpenAsk } from "../../shared/chat-transcript";
import {
  MOBILE_LIMITS,
  MOBILE_PROTOCOL_VERSION,
  approvalChallenge,
  pairingReplyTranscript,
  pairingTranscript,
  type MobileActivity,
  type MobileAgent,
  type MobileAsk,
  type MobileChatMessage,
  type MobileCommand,
  type MobileCommandEnvelope,
  type MobileEvent,
  type MobileManager,
  type MobileQuestionAsk,
  type MobileRefusal,
  type MobileWire,
} from "../../shared/mobile-protocol";
import type { PushAlert } from "../../shared/relay-protocol";
import { approvalAsk, judgeApproval } from "./approval-policy";
import { hmac, keyFromX963, newPairingCode, newToken, normalisePairingCode, open as openBox, sameMac, seal, sharedKey, verifyFaceId } from "./device-crypto";
import type { DeviceStore, PairedDevice } from "./device-store";
import { activityOf, cleanAttachments, imageSource, threadMessages, trimMessage, type Shot } from "./thread";

export interface ManagerRef {
  terminalId: string;
  workdeskId: string;
  workdeskName: string;
  name: string;
  agent: MobileAgent;
  /** In chat mode, so the phone can drive it. */
  chat: boolean;
}

export interface BridgeChat {
  running(terminalId: string): boolean;
  busy(terminalId: string): boolean;
  transcript(terminalId: string): ChatTranscript | null;
  send(terminalId: string, text: string, attachments?: ChatAttachment[]): boolean;
  interrupt(terminalId: string): void;
  answer(terminalId: string, requestId: string, decision: ApprovalDecision, note?: string): SettleAskResult;
  answerQuestion(terminalId: string, requestId: string, answers: ChatAnswers | null): SettleAskResult;
  openAsks(): OpenAsk[];
  lastReply(terminalId: string): string | null;
  /** The picture a tool call in this chat looked at (T-80), by the call's id. */
  viewedImage?(terminalId: string, toolCallId: string): string | null;
}

/** A picture, ready for the phone: a JPEG no larger than MOBILE_LIMITS allows, or null when it can't be read. */
export type ImageOut = { mime: string; data: Buffer; width?: number; height?: number } | null;

export interface MobileBridgeDeps {
  devices: DeviceStore;
  macName: () => string;
  managers: () => Promise<ManagerRef[]>;
  chat: BridgeChat;
  /** live: live text that isn't worth keeping for a phone that's away. */
  send: (wire: MobileWire, opts?: { live?: boolean }) => void;
  /** Wake the phones with a push that says only what kind of thing is waiting. */
  push?: (to: string, alert: PushAlert) => void;
  /** Tell the relay to drop a device: removed here, or one that failed to pair. */
  forget?: (deviceId: string) => void;
  now?: () => number;
  /** Keep a picture the phone sent as a file the agent can read. */
  saveAttachment?: (name: string, mime: string, data: Buffer) => Promise<ChatAttachment | null>;
  /** Read a picture the chat names, made small for the phone. */
  readImage?: (path: string) => Promise<ImageOut>;
  /** Shrink a picture the agent took (base64) for the phone. */
  shrinkImage?: (data: Buffer, mime: string) => Promise<ImageOut>;
  /** The board tasks a chat is on. */
  tasks?: (terminalId: string) => MobileActivity["tasks"];
  /** A phone paired, or was removed: for the settings screen. */
  changed?: () => void;
  log?: (line: string) => void;
}

interface VoiceToken {
  deviceId: string;
  terminalId: string;
  requestId: string;
  expiresAt: number;
}

interface Pairing {
  code: string;
  expiresAt: number;
  tries: number;
}

const CHAT_HISTORY_MESSAGES = 40;

export class MobileBridge {
  private keys = new Map<string, Buffer>();
  private managerCache = new Map<string, ManagerRef>();
  private voiceTokens = new Map<string, VoiceToken>();
  private pairing: Pairing | null = null;
  private deltas = new Map<string, string>();
  /** Chats whose last message changed since the last flush. */
  private liveDirty = new Set<string>();
  private activityDirty = new Set<string>();
  /** Pictures agents took that aren't files (browser screenshots), newest last, per chat. */
  private shots = new Map<string, Shot[]>();
  private shotSeq = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: MobileBridgeDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // ── Pairing ─────────────────────────────────────────────────────

  /** A code to type on the phone. A new one replaces the last. */
  startPairing(): { macId: string; code: string; expiresAt: string } {
    this.pairing = { code: newPairingCode(), expiresAt: this.now() + MOBILE_LIMITS.pairingCodeMs, tries: 0 };
    return { macId: this.deps.devices.macId, code: this.pairing.code, expiresAt: new Date(this.pairing.expiresAt).toISOString() };
  }

  cancelPairing(): void {
    this.pairing = null;
  }

  get pairingOpen(): boolean {
    return !!this.pairing && this.pairing.expiresAt > this.now();
  }

  removeDevice(deviceId: string): boolean {
    this.keys.delete(deviceId);
    for (const [token, v] of this.voiceTokens) if (v.deviceId === deviceId) this.voiceTokens.delete(token);
    const removed = this.deps.devices.remove(deviceId);
    this.deps.forget?.(deviceId);
    if (removed) this.deps.changed?.();
    return removed;
  }

  private handlePair(req: Extract<MobileWire, { kind: "pair_request" }>): void {
    const deviceId = typeof req.deviceId === "string" ? req.deviceId : "";
    if (!deviceId || deviceId.length > MOBILE_LIMITS.maxIdChars) return;
    // A refusal also takes a device the relay let in with the QR token back
    // out of the room, unless it was already paired here.
    const reply = (wire: MobileWire) => {
      this.deps.send(wire);
      if (wire.kind === "pair_result" && !wire.ok && !this.deps.devices.get(deviceId)) this.deps.forget?.(deviceId);
    };
    const pending = this.pairing;
    if (!pending || pending.expiresAt <= this.now()) {
      this.pairing = null;
      reply({ kind: "pair_result", deviceId, ok: false, reason: "expired" });
      return;
    }
    try {
      keyFromX963(req.agreeKey);
      keyFromX963(req.faceIdKey);
    } catch {
      reply({ kind: "pair_result", deviceId, ok: false, reason: "malformed" });
      return;
    }
    const macId = this.deps.devices.macId;
    const expected = hmac(normalisePairingCode(pending.code), pairingTranscript({ macId, deviceId, agreeKey: req.agreeKey, faceIdKey: req.faceIdKey }));
    if (typeof req.proof !== "string" || !sameMac(expected, req.proof)) {
      pending.tries += 1;
      if (pending.tries >= MOBILE_LIMITS.pairingTries) {
        this.pairing = null;
        reply({ kind: "pair_result", deviceId, ok: false, reason: "too_many_tries" });
      } else {
        reply({ kind: "pair_result", deviceId, ok: false, reason: "bad_code" });
      }
      return;
    }
    this.pairing = null;
    const name = typeof req.deviceName === "string" && req.deviceName.trim() ? req.deviceName.trim().slice(0, 80) : "iPhone";
    this.deps.devices.add({ deviceId, name, agreeKey: req.agreeKey, faceIdKey: req.faceIdKey, pairedAt: new Date(this.now()).toISOString() });
    this.keys.delete(deviceId);
    const macAgreeKey = this.deps.devices.macKey.publicKey;
    reply({
      kind: "pair_result",
      deviceId,
      ok: true,
      macAgreeKey,
      proof: hmac(normalisePairingCode(pending.code), pairingReplyTranscript({ macId, deviceId, macAgreeKey })),
    });
    this.deps.log?.(`[mobile] paired ${name}`);
    this.deps.changed?.();
  }

  // ── Wire in ─────────────────────────────────────────────────────

  /**
   * from: the device id the relay vouches for (its key's hash). A message
   * that claims to be from another device is dropped.
   */
  async handleWire(raw: unknown, from?: string): Promise<void> {
    if (!raw || typeof raw !== "object") return;
    const wire = raw as MobileWire;
    if (wire.kind === "pair_request") {
      if (from !== undefined && wire.deviceId !== from) return;
      return this.handlePair(wire);
    }
    if (wire.kind !== "cmd" || typeof wire.from !== "string" || !wire.box) return;
    if (from !== undefined && wire.from !== from) return;
    const device = this.deps.devices.get(wire.from);
    if (!device) return;
    const key = this.keyFor(device);
    const plain = openBox(key, wire.box);
    if (plain === null) return;
    let envelope: MobileCommandEnvelope;
    try {
      envelope = JSON.parse(plain) as MobileCommandEnvelope;
    } catch {
      return;
    }
    if (envelope?.v !== MOBILE_PROTOCOL_VERSION || !envelope.cmd || typeof envelope.at !== "string") return;
    const at = Date.parse(envelope.at);
    if (!Number.isFinite(at) || Math.abs(at - this.now()) > MOBILE_LIMITS.clockSkewMs) return;
    if (!this.deps.devices.takeSeq(device.deviceId, envelope.seq, new Date(this.now()).toISOString())) return;
    try {
      await this.dispatch(device, envelope.seq, envelope.cmd);
    } catch (error) {
      this.deps.log?.(`[mobile] command failed: ${error instanceof Error ? error.message : String(error)}`);
      this.tell(device, { type: "result", seq: envelope.seq, ok: false, refusal: "failed" });
    }
  }

  private keyFor(device: PairedDevice): Buffer {
    let key = this.keys.get(device.deviceId);
    if (!key) {
      key = sharedKey(this.deps.devices.macKey, device.agreeKey, this.deps.devices.macId, device.deviceId);
      this.keys.set(device.deviceId, key);
    }
    return key;
  }

  private tell(device: PairedDevice, event: MobileEvent, live = false): void {
    this.deps.send({ kind: "evt", to: device.deviceId, box: seal(this.keyFor(device), JSON.stringify(event)) }, live ? { live: true } : undefined);
  }

  private tellAll(event: MobileEvent, live = false): void {
    for (const device of this.deps.devices.list()) this.tell(device, event, live);
  }

  private ok(device: PairedDevice, seq: number): void {
    this.tell(device, { type: "result", seq, ok: true });
  }

  private refuse(device: PairedDevice, seq: number, refusal: MobileRefusal, detail?: string): void {
    this.tell(device, { type: "result", seq, ok: false, refusal, ...(detail ? { detail } : {}) });
  }

  // ── Commands ────────────────────────────────────────────────────

  async refreshManagers(): Promise<ManagerRef[]> {
    const list = await this.deps.managers();
    this.managerCache = new Map(list.map((m) => [m.terminalId, m]));
    return list;
  }

  private async manager(terminalId: unknown): Promise<ManagerRef | null> {
    if (typeof terminalId !== "string" || terminalId.length > MOBILE_LIMITS.maxIdChars) return null;
    if (!this.managerCache.has(terminalId)) await this.refreshManagers();
    return this.managerCache.get(terminalId) ?? null;
  }

  async managerList(): Promise<MobileManager[]> {
    const list = await this.refreshManagers();
    const asks = this.deps.chat.openAsks();
    return list.map((m) => {
      const running = m.chat && this.deps.chat.running(m.terminalId);
      const transcript = m.chat ? this.deps.chat.transcript(m.terminalId) : null;
      const last = transcript ? lastAssistantText(transcript) : null;
      return {
        terminalId: m.terminalId,
        workdeskId: m.workdeskId,
        workdeskName: m.workdeskName,
        name: m.name,
        agent: m.agent,
        chat: m.chat,
        running,
        busy: running && this.deps.chat.busy(m.terminalId),
        openAsks: asks.filter((a) => a.terminalId === m.terminalId).length,
        ...(last ? { lastReply: clip(last, 160) } : {}),
      };
    });
  }

  private asksFor(terminalIds: Set<string>): MobileAsk[] {
    const out: MobileAsk[] = [];
    for (const ask of this.deps.chat.openAsks()) {
      if (!terminalIds.has(ask.terminalId)) continue;
      out.push(ask.kind === "approval"
        ? approvalAsk(ask.terminalId, ask.requestId, ask.approval.toolName, ask.approval.input, ask.at)
        : questionAsk(ask.terminalId, ask.requestId, ask.question.questions, ask.at));
    }
    return out;
  }

  private findAsk(terminalId: string, requestId: unknown): OpenAsk | null {
    if (typeof requestId !== "string" || requestId.length > MOBILE_LIMITS.maxRequestIdChars) return null;
    return this.deps.chat.openAsks().find((a) => a.terminalId === terminalId && a.requestId === requestId) ?? null;
  }

  private async dispatch(device: PairedDevice, seq: number, cmd: MobileCommand): Promise<void> {
    switch (cmd.type) {
      case "hello": {
        this.tell(device, { type: "hello", macName: this.deps.macName(), version: MOBILE_PROTOCOL_VERSION });
        this.tell(device, { type: "managers", managers: await this.managerList() });
        return this.ok(device, seq);
      }
      case "list_managers": {
        this.tell(device, { type: "managers", managers: await this.managerList() });
        return this.ok(device, seq);
      }
      case "list_asks": {
        const list = await this.refreshManagers();
        this.tell(device, { type: "asks", asks: this.asksFor(new Set(list.map((m) => m.terminalId))) });
        return this.ok(device, seq);
      }
      case "open_chat": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        const transcript = this.deps.chat.transcript(m.terminalId);
        this.tell(device, {
          type: "chat",
          terminalId: m.terminalId,
          messages: transcript ? chatMessages(transcript).slice(-CHAT_HISTORY_MESSAGES) : [],
          running: this.deps.chat.running(m.terminalId) && this.deps.chat.busy(m.terminalId),
          asks: this.asksFor(new Set([m.terminalId])),
        });
        this.tell(device, {
          type: "thread",
          terminalId: m.terminalId,
          messages: transcript ? threadMessages(transcript, this.shots.get(m.terminalId)) : [],
          running: this.deps.chat.running(m.terminalId) && this.deps.chat.busy(m.terminalId),
          asks: this.asksFor(new Set([m.terminalId])),
          activity: this.activity(m.terminalId),
        });
        return this.ok(device, seq);
      }
      case "send": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        const pictures = cleanAttachments(cmd.attachments);
        if (pictures === undefined) return this.refuse(device, seq, "malformed");
        // A photo can go on its own; otherwise there must be words.
        if (typeof cmd.text !== "string" || (!cmd.text.trim() && !pictures?.length)) return this.refuse(device, seq, "malformed");
        if (cmd.text.length > MOBILE_LIMITS.maxTextChars) return this.refuse(device, seq, "too_long");
        if (!this.deps.chat.running(m.terminalId)) return this.refuse(device, seq, "not_running");
        const attachments: ChatAttachment[] = [];
        if (pictures?.length) {
          if (!this.deps.saveAttachment) return this.refuse(device, seq, "failed");
          for (const p of pictures) {
            const saved = await this.deps.saveAttachment(p.name, p.mime, p.data);
            if (!saved) return this.refuse(device, seq, "failed");
            attachments.push(saved);
          }
        }
        const sent = attachments.length ? this.deps.chat.send(m.terminalId, cmd.text, attachments) : this.deps.chat.send(m.terminalId, cmd.text);
        return sent ? this.ok(device, seq) : this.refuse(device, seq, "failed");
      }
      case "get_image": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        const source = imageSource(cmd.ref, this.deps.chat.transcript(m.terminalId), this.shots.get(m.terminalId) ?? [], (id) => this.deps.chat.viewedImage?.(m.terminalId, id) ?? null);
        const ref = String(cmd.ref);
        let out: ImageOut = null;
        if (source?.kind === "file") out = (await this.deps.readImage?.(source.path)) ?? null;
        else if (source?.kind === "shot") {
          const s = source.shot;
          out = s.data.length <= MOBILE_LIMITS.imageChars
            ? { mime: s.mime, data: Buffer.from(s.data, "base64"), ...(s.width ? { width: s.width } : {}), ...(s.height ? { height: s.height } : {}) }
            : ((await this.deps.shrinkImage?.(Buffer.from(s.data, "base64"), s.mime)) ?? null);
        }
        const data = out?.data.toString("base64");
        if (!out || !data || data.length > MOBILE_LIMITS.imageChars) {
          this.tell(device, { type: "image_missing", terminalId: m.terminalId, ref });
          return this.ok(device, seq);
        }
        this.tell(device, { type: "image", terminalId: m.terminalId, ref, mime: out.mime, data, ...(out.width ? { width: out.width } : {}), ...(out.height ? { height: out.height } : {}) }, true);
        return this.ok(device, seq);
      }
      case "interrupt": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        if (!m.chat) return this.refuse(device, seq, "not_a_chat");
        this.deps.chat.interrupt(m.terminalId);
        return this.ok(device, seq);
      }
      case "prepare_voice_approval": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        const open = this.findAsk(m.terminalId, cmd.requestId);
        if (!open || open.kind !== "approval") return this.refuse(device, seq, "ask_gone");
        const ask = approvalAsk(open.terminalId, open.requestId, open.approval.toolName, open.approval.input, open.at);
        if (ask.risk) return this.refuse(device, seq, "risky_needs_face_id", ask.risk);
        this.sweepTokens();
        const voiceToken = newToken();
        const expiresAt = this.now() + MOBILE_LIMITS.voiceTokenMs;
        this.voiceTokens.set(voiceToken, { deviceId: device.deviceId, terminalId: m.terminalId, requestId: open.requestId, expiresAt });
        this.tell(device, { type: "voice_approval", terminalId: m.terminalId, requestId: open.requestId, readBack: ask.readBack, voiceToken, expiresAt: new Date(expiresAt).toISOString() });
        return this.ok(device, seq);
      }
      case "answer_approval": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        const open = this.findAsk(m.terminalId, cmd.requestId);
        if (!open || open.kind !== "approval") return this.refuse(device, seq, "ask_gone");
        const ask = approvalAsk(open.terminalId, open.requestId, open.approval.toolName, open.approval.input, open.at);
        const verdict = judgeApproval(ask, cmd);
        if (!verdict.ok) return this.refuse(device, seq, verdict.refusal);
        if (verdict.decision === "allow_once" && cmd.via === "voice") {
          const token = cmd.voiceToken ? this.voiceTokens.get(cmd.voiceToken) : undefined;
          if (cmd.voiceToken) this.voiceTokens.delete(cmd.voiceToken);
          if (!token || token.deviceId !== device.deviceId || token.terminalId !== m.terminalId || token.requestId !== open.requestId || token.expiresAt <= this.now()) {
            return this.refuse(device, seq, "voice_token_stale");
          }
        }
        if (verdict.decision === "allow_once" && ask.risk) {
          const challenge = approvalChallenge({ macId: this.deps.devices.macId, deviceId: device.deviceId, terminalId: m.terminalId, requestId: open.requestId, seq });
          if (!cmd.faceIdSignature || !verifyFaceId(device.faceIdKey, challenge, cmd.faceIdSignature)) {
            return this.refuse(device, seq, "face_id_signature_bad");
          }
        }
        return this.settled(device, seq, this.deps.chat.answer(m.terminalId, open.requestId, verdict.decision));
      }
      case "answer_question": {
        const m = await this.manager(cmd.terminalId);
        if (!m) return this.refuse(device, seq, "unknown_manager");
        const open = this.findAsk(m.terminalId, cmd.requestId);
        if (!open || open.kind !== "question") return this.refuse(device, seq, "ask_gone");
        if (open.question.questions.some((q) => q.secret)) return this.refuse(device, seq, "secret_answer_on_mac");
        const answers = cleanAnswers(cmd.answers);
        if (answers === undefined) return this.refuse(device, seq, "malformed");
        return this.settled(device, seq, this.deps.chat.answerQuestion(m.terminalId, open.requestId, answers));
      }
      default:
        return this.refuse(device, seq, "malformed");
    }
  }

  private settled(device: PairedDevice, seq: number, result: SettleAskResult): void {
    if (result.ok) return this.ok(device, seq);
    if (result.reason === "already_settled" || result.reason === "gone") return this.refuse(device, seq, "ask_gone");
    if (result.reason === "invalid") return this.refuse(device, seq, result.problem === "too_long" ? "too_long" : "malformed");
    return this.refuse(device, seq, "failed");
  }

  private sweepTokens(): void {
    const now = this.now();
    for (const [token, v] of this.voiceTokens) if (v.expiresAt <= now) this.voiceTokens.delete(token);
  }

  // ── Events out ──────────────────────────────────────────────────

  /** Every chat event Feynest records; only managers' reach the phone. */
  onChatEvent(terminalId: string, event: ChatEvent): void {
    if (!this.managerCache.has(terminalId) || this.deps.devices.list().length === 0) return;
    switch (event.kind) {
      case "text_delta":
        this.deltas.set(terminalId, (this.deltas.get(terminalId) ?? "") + event.text);
        this.markLive(terminalId);
        return;
      case "user_message":
      case "block_start":
      case "thinking_delta":
      case "tool_input_delta":
      case "block_done":
      case "tool_result":
      case "subagent_activity":
      case "started":
        this.markLive(terminalId);
        return;
      case "job":
      case "jobs_running":
      case "plan":
        this.activityDirty.add(terminalId);
        this.flushTimer ??= setTimeout(() => this.flush(), MOBILE_LIMITS.deltaFlushMs);
        return;
      case "approval_request":
        this.flush();
        this.tellAll({ type: "ask", ask: approvalAsk(terminalId, event.requestId, event.toolName, event.input, event.ask?.at ?? new Date(this.now()).toISOString()) });
        this.deps.push?.("*", "approval");
        return;
      case "question_request":
        this.flush();
        this.tellAll({ type: "ask", ask: questionAsk(terminalId, event.requestId, event.questions, event.ask?.at ?? new Date(this.now()).toISOString()) });
        this.deps.push?.("*", "question");
        return;
      case "approval_settled":
      case "question_settled":
        for (const [token, v] of this.voiceTokens) if (v.terminalId === terminalId && v.requestId === event.requestId) this.voiceTokens.delete(token);
        this.tellAll({ type: "ask_settled", terminalId, requestId: event.requestId });
        return;
      case "turn_ended": {
        if (event.housekeeping) return;
        this.liveDirty.add(terminalId);
        this.activityDirty.add(terminalId);
        this.flush();
        const reply = this.deps.chat.lastReply(terminalId);
        if (reply && event.outcome === "success") {
          this.tellAll({ type: "reply_done", terminalId, text: reply });
          this.deps.push?.("*", "reply");
        }
        this.tellAll({ type: "turn_ended", terminalId, outcome: event.outcome, ...(event.error ? { error: clip(event.error, 300) } : {}) });
        return;
      }
      default:
        return;
    }
  }

  private markLive(terminalId: string): void {
    this.liveDirty.add(terminalId);
    this.flushTimer ??= setTimeout(() => this.flush(), MOBILE_LIMITS.deltaFlushMs);
  }

  private activity(terminalId: string): MobileActivity {
    return activityOf(this.deps.chat.transcript(terminalId), this.deps.tasks?.(terminalId) ?? []);
  }

  /**
   * A picture an agent took that isn't a file (a browser screenshot, by the
   * terminal that asked for it). Kept for the phone to ask for, and shown in
   * the reply after the tool call that took it.
   */
  onScreenshot(terminalId: string, shot: { data: string; mime?: string; width?: number; height?: number }): void {
    if (!this.managerCache.has(terminalId) || this.deps.devices.list().length === 0) return;
    if (typeof shot.data !== "string" || !shot.data) return;
    const transcript = this.deps.chat.transcript(terminalId);
    const last = transcript?.messages.at(-1);
    if (!last || last.role !== "assistant") return;
    const running = [...last.parts].reverse().find((p) => p.type === "tool");
    const list = this.shots.get(terminalId) ?? [];
    list.push({
      ref: `shot:${++this.shotSeq}`,
      messageId: last.id,
      afterKey: running?.key ?? null,
      mime: shot.mime ?? "image/jpeg",
      data: shot.data,
      ...(shot.width ? { width: shot.width } : {}),
      ...(shot.height ? { height: shot.height } : {}),
    });
    // The newest few, so a long browsing session doesn't grow without end.
    this.shots.set(terminalId, list.slice(-12));
    this.markLive(terminalId);
  }

  flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const pending = [...this.deltas];
    this.deltas.clear();
    for (const [terminalId, text] of pending) if (text) this.tellAll({ type: "delta", terminalId, text }, true);
    const live = [...this.liveDirty];
    this.liveDirty.clear();
    for (const terminalId of live) {
      const transcript = this.deps.chat.transcript(terminalId);
      const last = transcript?.messages.at(-1);
      if (!transcript || !last) continue;
      const running = this.deps.chat.running(terminalId) && this.deps.chat.busy(terminalId);
      // While a turn runs it's only worth something live; its end is kept for a phone that's away.
      this.tellAll({ type: "thread_live", terminalId, message: trimMessage(last, this.shots.get(terminalId)), running }, running);
    }
    const acts = [...this.activityDirty];
    this.activityDirty.clear();
    for (const terminalId of acts) this.tellAll({ type: "activity", terminalId, activity: this.activity(terminalId) }, true);
  }

  stop(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.deltas.clear();
    this.liveDirty.clear();
    this.activityDirty.clear();
    this.shots.clear();
    this.voiceTokens.clear();
    this.keys.clear();
    this.pairing = null;
  }
}

// ── Helpers ───────────────────────────────────────────────────────

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

export function questionAsk(terminalId: string, requestId: string, questions: readonly ChatQuestion[], at: string): MobileQuestionAsk {
  return {
    kind: "question",
    terminalId,
    requestId,
    at,
    secret: questions.some((q) => q.secret),
    questions: questions.map((q) => ({
      id: q.id,
      header: q.header,
      question: q.question,
      options: q.options,
      multiSelect: q.multiSelect,
      allowOther: q.allowOther,
    })),
  };
}

export function chatMessages(transcript: ChatTranscript): MobileChatMessage[] {
  const out: MobileChatMessage[] = [];
  for (const m of transcript.messages) {
    if (m.role === "user") out.push({ id: m.id, role: "user", text: m.text, at: m.at });
    else if (m.role === "assistant") {
      const text = m.parts.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n\n").trim();
      if (text) out.push({ id: m.id, role: "assistant", text });
    }
  }
  return out;
}

function lastAssistantText(transcript: ChatTranscript): string | null {
  const messages = chatMessages(transcript);
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === "assistant") return messages[i].text;
  return null;
}

/** The answers, bounded as the Mac's own screen bounds them; undefined when malformed. */
function cleanAnswers(raw: unknown): ChatAnswers | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > CHAT_ANSWER_LIMITS.maxQuestions) return undefined;
  const out: ChatAnswers = {};
  for (const [id, picks] of entries) {
    if (id.length > CHAT_ANSWER_LIMITS.maxIdChars || !Array.isArray(picks) || picks.length > CHAT_ANSWER_LIMITS.maxPicks) return undefined;
    if (!picks.every((p) => typeof p === "string" && p.length <= CHAT_ANSWER_LIMITS.maxAnswerChars)) return undefined;
    out[id] = picks as string[];
  }
  return out;
}
