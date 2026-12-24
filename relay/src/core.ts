/**
 * One Mac's room: who may connect, where each message goes, what waits for
 * someone who is away, and when to send a push. Pure logic over three small
 * interfaces, so it runs the same in the Durable Object and in tests.
 */

import {
  RELAY_CLOSE,
  RELAY_LIMITS,
  RELAY_PROTOCOL_VERSION,
  helloSigningString,
  type DeviceKind,
  type PushAlert,
  type PushMeta,
  type RelayClientFrame,
  type RelayDevice,
  type RelayErrorCode,
  type RelayRole,
  type RelayServerFrame,
} from "../../shared/relay-protocol";
import { ID_PATTERN, b64urlDecode, idForKey, sha256b64url, verifyP256 } from "./crypto";
import { ringsAsCall, type PushSender } from "./apns";

/** What a socket remembers after its hello, kept across hibernation. */
export interface Attachment {
  role: RelayRole;
  /** "mac", or the device id. */
  id: string;
}

export interface RoomSocket {
  attachment(): Attachment | null;
  attach(a: Attachment): void;
  send(text: string): void;
  close(code: number, reason: string): void;
}

/** The Durable Object storage calls the room uses. */
export interface RoomStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T>(options: { prefix: string }): Promise<Map<string, T>>;
}

interface StoredDevice {
  id: string;
  name: string;
  kind: DeviceKind;
  addedAt: number;
  lastSeenAt?: number;
  apns?: { token: string; sandbox: boolean };
  /** PushKit VoIP token: approvals and questions ring as a call. */
  voip?: { token: string; sandbox: boolean };
}

interface Queued {
  from: string;
  wire: unknown;
  at: number;
}

const KINDS: DeviceKind[] = ["phone", "watch", "tv", "glasses", "other"];
const ALERTS: PushAlert[] = ["approval", "question", "reply"];

export class RoomCore {
  private pushTimes: number[] = [];

  constructor(
    private readonly roomId: string,
    private readonly storage: RoomStorage,
    private readonly sockets: () => RoomSocket[],
    private readonly push: PushSender,
    private readonly now: () => number = Date.now,
    private readonly log: (line: string) => void = () => {},
  ) {}

  // ── Socket events ─────────────────────────────────────────────────

  async message(sock: RoomSocket, data: string | ArrayBuffer): Promise<void> {
    const text = typeof data === "string" ? data : new TextDecoder().decode(data);
    if (text.length > RELAY_LIMITS.maxFrameBytes) return this.fail(sock, "too_big");
    let frame: RelayClientFrame;
    try {
      frame = JSON.parse(text) as RelayClientFrame;
    } catch {
      return this.fail(sock, "bad_frame");
    }
    if (!frame || typeof frame !== "object" || typeof frame.t !== "string") return this.fail(sock, "bad_frame");

    const who = sock.attachment();
    if (!who) {
      if (frame.t !== "hello") return this.refuse(sock, "bad_hello", RELAY_CLOSE.badHello, "say hello first");
      return this.hello(sock, frame);
    }
    if (frame.t === "hello") return this.fail(sock, "bad_frame", "already said hello");

    if (who.role === "mac") {
      if (frame.t === "send") return this.send(who, frame, text.length);
      if (frame.t === "invite") return this.invite(sock, frame);
      if (frame.t === "remove_device") return this.removeDevice(sock, frame.deviceId);
      if (frame.t === "push") return this.sendPush(sock, frame);
      return this.fail(sock, "not_allowed", frame.t);
    }
    if (frame.t === "send") {
      if (frame.to !== "mac") return this.fail(sock, "not_allowed", "a device sends only to the Mac");
      return this.send(who, frame, text.length);
    }
    if (frame.t === "apns") return this.saveApns(sock, who.id, frame);
    if (frame.t === "apns_voip") return this.saveVoip(sock, who.id, frame);
    if (frame.t === "leave") return this.leaveDevice(sock, who.id);
    return this.fail(sock, "not_allowed", frame.t);
  }

  async closed(sock: RoomSocket): Promise<void> {
    const who = sock.attachment();
    if (!who) return;
    const at = this.now();
    const stillOpen = this.socketsFor(who.id).some((s) => s !== sock);
    if (stillOpen) return;
    if (who.role === "mac") {
      this.toDevices({ t: "presence", id: "mac", online: false, at });
      await this.storage.put("macSeenAt", at);
    } else {
      this.toMac({ t: "presence", id: who.id, online: false, at });
      const device = await this.storage.get<StoredDevice>(`dev:${who.id}`);
      if (device) await this.storage.put(`dev:${who.id}`, { ...device, lastSeenAt: at });
    }
  }

  // ── Hello ─────────────────────────────────────────────────────────

  private async hello(sock: RoomSocket, frame: Extract<RelayClientFrame, { t: "hello" }>): Promise<void> {
    const at = this.now();
    if (frame.v !== RELAY_PROTOCOL_VERSION || (frame.role !== "mac" && frame.role !== "device") || typeof frame.ts !== "number")
      return this.refuse(sock, "bad_hello", RELAY_CLOSE.badHello);
    if (Math.abs(at - frame.ts) > RELAY_LIMITS.helloSkewMs) return this.refuse(sock, "stale_hello", RELAY_CLOSE.badHello);
    const spki = typeof frame.key === "string" ? b64urlDecode(frame.key) : null;
    const sig = typeof frame.sig === "string" ? b64urlDecode(frame.sig) : null;
    if (!spki || !sig) return this.refuse(sock, "bad_hello", RELAY_CLOSE.badHello);
    const ok = await verifyP256(spki, sig, helloSigningString({ roomId: this.roomId, role: frame.role, ts: frame.ts }));
    if (!ok) return this.refuse(sock, "bad_signature", RELAY_CLOSE.badHello);
    const keyId = await idForKey(spki);

    if (frame.role === "mac") {
      if (keyId !== this.roomId) return this.refuse(sock, "wrong_room", RELAY_CLOSE.badHello);
      this.replaceOthers(sock, "mac");
      sock.attach({ role: "mac", id: "mac" });
      await this.storage.delete("macSeenAt");
      this.sendTo(sock, { t: "welcome", v: RELAY_PROTOCOL_VERSION, role: "mac", id: "mac", devices: await this.deviceList() });
      await this.flush(sock, "mac");
      this.toDevices({ t: "presence", id: "mac", online: true, at });
      return;
    }

    let device = await this.storage.get<StoredDevice>(`dev:${keyId}`);
    if (!device) {
      const joined = await this.join(keyId, frame, at);
      if (!joined) return this.refuse(sock, "not_paired", RELAY_CLOSE.notPaired);
      device = joined;
    }
    this.replaceOthers(sock, keyId);
    sock.attach({ role: "device", id: keyId });
    await this.storage.put(`dev:${keyId}`, { ...device, lastSeenAt: at });
    const macSeenAt = await this.storage.get<number>("macSeenAt");
    const macOnline = this.socketsFor("mac").length > 0;
    this.sendTo(sock, {
      t: "welcome",
      v: RELAY_PROTOCOL_VERSION,
      role: "device",
      id: keyId,
      macOnline,
      ...(macOnline || macSeenAt === undefined ? {} : { macSeenAt }),
    });
    await this.flush(sock, keyId);
    this.toMac({ t: "presence", id: keyId, online: true, at });
  }

  /** A device the room doesn't know: let it in once, with an unused invite. */
  private async join(id: string, frame: Extract<RelayClientFrame, { t: "hello" }>, at: number): Promise<StoredDevice | null> {
    if (typeof frame.invite !== "string" || frame.invite.length < 16 || frame.invite.length > 128) return null;
    const hash = await sha256b64url(frame.invite);
    const invite = await this.storage.get<{ expiresAt: number }>(`inv:${hash}`);
    if (!invite) return null;
    await this.storage.delete(`inv:${hash}`);
    if (invite.expiresAt < at) return null;
    const existing = await this.storage.list<StoredDevice>({ prefix: "dev:" });
    if (existing.size >= RELAY_LIMITS.maxDevices) return null;
    const device: StoredDevice = {
      id,
      name: cleanName(frame.name),
      kind: KINDS.includes(frame.kind as DeviceKind) ? (frame.kind as DeviceKind) : "phone",
      addedAt: at,
    };
    await this.storage.put(`dev:${id}`, device);
    this.toMac({ t: "device_added", device: this.view(device) });
    return device;
  }

  // ── Mac and device commands ───────────────────────────────────────

  private async send(who: Attachment, frame: Extract<RelayClientFrame, { t: "send" }>, size: number): Promise<void> {
    const at = this.now();
    const targets =
      who.role === "device" ? ["mac"] : frame.to === "*" ? [...(await this.storage.list<StoredDevice>({ prefix: "dev:" })).values()].map((d) => d.id) : [frame.to];
    for (const to of targets) {
      if (to !== "mac" && !(await this.storage.get<StoredDevice>(`dev:${to}`))) {
        if (frame.to !== "*") this.toMac({ t: "error", code: "unknown_device", detail: to });
        continue;
      }
      const out: RelayServerFrame = { t: "recv", from: who.id, wire: frame.wire, at };
      const open = this.socketsFor(to);
      if (open.length) for (const s of open) this.sendTo(s, out);
      else if (frame.queue !== false && size <= RELAY_LIMITS.maxQueuedFrameBytes) await this.enqueue(to, { from: who.id, wire: frame.wire, at });
    }
  }

  private async invite(sock: RoomSocket, frame: Extract<RelayClientFrame, { t: "invite" }>): Promise<void> {
    const at = this.now();
    if (typeof frame.tokenHash !== "string" || !ID_PATTERN.test(frame.tokenHash) || typeof frame.expiresAt !== "number")
      return this.fail(sock, "bad_frame", "invite");
    const expiresAt = Math.min(frame.expiresAt, at + RELAY_LIMITS.maxInviteMs);
    const open = await this.storage.list<{ expiresAt: number }>({ prefix: "inv:" });
    const live = [...open].filter(([key, v]) => {
      if (v.expiresAt >= at) return true;
      void this.storage.delete(key);
      return false;
    });
    // Keep the newest few: an old QR code on screen stops working.
    live.sort((a, b) => a[1].expiresAt - b[1].expiresAt);
    while (live.length >= RELAY_LIMITS.maxOpenInvites) await this.storage.delete(live.shift()![0]);
    await this.storage.put(`inv:${frame.tokenHash}`, { expiresAt });
  }

  private async removeDevice(sock: RoomSocket, deviceId: string): Promise<void> {
    if (typeof deviceId !== "string" || !ID_PATTERN.test(deviceId)) return this.fail(sock, "bad_frame", "remove_device");
    await this.storage.delete(`dev:${deviceId}`);
    for (const key of (await this.storage.list({ prefix: `q:${deviceId}:` })).keys()) await this.storage.delete(key);
    for (const s of this.socketsFor(deviceId)) {
      this.sendTo(s, { t: "removed" });
      s.close(RELAY_CLOSE.removed, "removed");
    }
  }

  private async leaveDevice(sock: RoomSocket, deviceId: string): Promise<void> {
    await this.storage.delete(`dev:${deviceId}`);
    for (const key of (await this.storage.list({ prefix: `q:${deviceId}:` })).keys()) await this.storage.delete(key);
    this.toMac({ t: "device_removed", id: deviceId });
    for (const s of this.socketsFor(deviceId)) {
      if (s !== sock) s.close(RELAY_CLOSE.removed, "left");
    }
    sock.close(1000, "left");
  }

  private async sendPush(sock: RoomSocket, frame: Extract<RelayClientFrame, { t: "push" }>): Promise<void> {
    const { to, alert } = frame;
    if (!ALERTS.includes(alert)) return this.fail(sock, "bad_frame", "push");
    const at = this.now();
    this.pushTimes = this.pushTimes.filter((t) => at - t < 60_000);
    if (this.pushTimes.length >= RELAY_LIMITS.pushesPerMinute) return;
    this.pushTimes.push(at);
    const meta: PushMeta | undefined =
      frame.title || frame.body || frame.collapseId || frame.threadId || frame.terminalId || frame.callerName
        ? {
            ...(typeof frame.title === "string" && frame.title ? { title: frame.title } : {}),
            ...(typeof frame.body === "string" && frame.body ? { body: frame.body } : {}),
            ...(typeof frame.collapseId === "string" && frame.collapseId ? { collapseId: frame.collapseId } : {}),
            ...(typeof frame.threadId === "string" && frame.threadId ? { threadId: frame.threadId } : {}),
            ...(typeof frame.terminalId === "string" && frame.terminalId ? { terminalId: frame.terminalId } : {}),
            ...(typeof frame.callerName === "string" && frame.callerName ? { callerName: frame.callerName } : {}),
          }
        : undefined;
    const devices = [...(await this.storage.list<StoredDevice>({ prefix: "dev:" })).values()].filter((d) => to === "*" || d.id === to);
    for (let device of devices) {
      // Something waiting on you rings as a call where the phone asked for it; a reply never does.
      if (device.voip && ringsAsCall(alert) && this.push.sendVoip) {
        const rang = meta ? await this.push.sendVoip(device.voip, alert, this.roomId, meta) : await this.push.sendVoip(device.voip, alert, this.roomId);
        if (rang === "sent") continue;
        if (rang === "gone") {
          device = { ...device, voip: undefined };
          await this.storage.put(`dev:${device.id}`, device);
        }
        if (rang === "failed") this.log(`voip push failed for a device in ${this.roomId.slice(0, 8)}`);
        // Didn't ring: the ordinary alert still goes, so the ask isn't missed.
      }
      if (!device.apns) continue;
      const result = meta ? await this.push.send(device.apns, alert, this.roomId, meta) : await this.push.send(device.apns, alert, this.roomId);
      if (result === "gone") await this.storage.put(`dev:${device.id}`, { ...device, apns: undefined });
      if (result === "failed") this.log(`push failed for a device in ${this.roomId.slice(0, 8)}`);
    }
  }

  private async saveVoip(sock: RoomSocket, id: string, frame: Extract<RelayClientFrame, { t: "apns_voip" }>): Promise<void> {
    const device = await this.storage.get<StoredDevice>(`dev:${id}`);
    if (!device) return;
    if (frame.token === null) {
      await this.storage.put(`dev:${id}`, { ...device, voip: undefined } satisfies StoredDevice);
      return;
    }
    if (typeof frame.token !== "string" || !/^[0-9a-fA-F]{32,200}$/.test(frame.token)) return this.fail(sock, "bad_frame", "apns_voip");
    await this.storage.put(`dev:${id}`, { ...device, voip: { token: frame.token.toLowerCase(), sandbox: frame.sandbox === true } } satisfies StoredDevice);
  }

  private async saveApns(sock: RoomSocket, id: string, frame: Extract<RelayClientFrame, { t: "apns" }>): Promise<void> {
    const device = await this.storage.get<StoredDevice>(`dev:${id}`);
    if (!device) return;
    if (frame.token === null) {
      const updated: StoredDevice = { ...device, apns: undefined };
      await this.storage.put(`dev:${id}`, updated);
      this.toMac({ t: "device_added", device: this.view(updated) });
      return;
    }
    if (typeof frame.token !== "string" || !/^[0-9a-fA-F]{32,200}$/.test(frame.token)) return this.fail(sock, "bad_frame", "apns");
    const updated: StoredDevice = { ...device, apns: { token: frame.token.toLowerCase(), sandbox: frame.sandbox === true } };
    await this.storage.put(`dev:${id}`, updated);
    this.toMac({ t: "device_added", device: this.view(updated) });
  }

  // ── Queue ─────────────────────────────────────────────────────────

  private async enqueue(to: string, item: Queued): Promise<void> {
    const seq = ((await this.storage.get<number>("qseq")) ?? 0) + 1;
    await this.storage.put("qseq", seq);
    await this.storage.put(`q:${to}:${String(seq).padStart(12, "0")}`, item);
    const waiting = [...(await this.storage.list({ prefix: `q:${to}:` })).keys()].sort();
    while (waiting.length > RELAY_LIMITS.maxQueuedPerRecipient) await this.storage.delete(waiting.shift()!);
  }

  private async flush(sock: RoomSocket, to: string): Promise<void> {
    const at = this.now();
    const waiting = [...(await this.storage.list<Queued>({ prefix: `q:${to}:` }))].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    for (const [key, item] of waiting) {
      if (at - item.at <= RELAY_LIMITS.queueTtlMs) this.sendTo(sock, { t: "recv", from: item.from, wire: item.wire, at: item.at });
      await this.storage.delete(key);
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────

  private socketsFor(id: string): RoomSocket[] {
    return this.sockets().filter((s) => s.attachment()?.id === id);
  }

  private replaceOthers(sock: RoomSocket, id: string): void {
    for (const s of this.socketsFor(id)) if (s !== sock) s.close(RELAY_CLOSE.replaced, "replaced by a newer connection");
  }

  private toMac(frame: RelayServerFrame): void {
    for (const s of this.socketsFor("mac")) this.sendTo(s, frame);
  }

  private toDevices(frame: RelayServerFrame): void {
    for (const s of this.sockets()) if (s.attachment()?.role === "device") this.sendTo(s, frame);
  }

  private sendTo(sock: RoomSocket, frame: RelayServerFrame): void {
    try {
      sock.send(JSON.stringify(frame));
    } catch {
      // The socket is closing; the close event tidies up.
    }
  }

  private fail(sock: RoomSocket, code: RelayErrorCode, detail?: string): void {
    this.sendTo(sock, { t: "error", code, ...(detail ? { detail } : {}) });
  }

  private refuse(sock: RoomSocket, code: RelayErrorCode, closeCode: number, detail?: string): void {
    this.fail(sock, code, detail);
    sock.close(closeCode, code);
  }

  private async deviceList(): Promise<RelayDevice[]> {
    const devices = [...(await this.storage.list<StoredDevice>({ prefix: "dev:" })).values()];
    return devices.sort((a, b) => a.addedAt - b.addedAt).map((d) => this.view(d));
  }

  private view(d: StoredDevice): RelayDevice {
    return {
      id: d.id,
      name: d.name,
      kind: d.kind,
      addedAt: d.addedAt,
      ...(d.lastSeenAt ? { lastSeenAt: d.lastSeenAt } : {}),
      online: this.socketsFor(d.id).length > 0,
      push: !!d.apns,
    };
  }
}

function cleanName(name: unknown): string {
  const text = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  return text.slice(0, RELAY_LIMITS.maxNameChars) || "iPhone";
}
