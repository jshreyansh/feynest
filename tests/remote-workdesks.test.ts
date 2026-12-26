import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { RemoteEvent, RemoteHost } from "../shared/host-protocol.ts";
import type { MobileWorkdesk } from "../shared/mobile-protocol.ts";
import { applyRemoteEvent, asksIn, canThere, findWorkdesk, firstChat, keepOpen, openRemote, openRemoteChat, type RemoteOpen } from "../src/remote/remoteModel.ts";
import { remoteWords as en } from "../src/i18n/remote.en.ts";
import { remoteWords as zh } from "../src/i18n/remote.zh.ts";

const thread = (terminalId: string, over = {}) => ({ terminalId, workdeskId: "w1", workdeskName: "App", name: terminalId, agent: "claude", chat: true, isManager: false, running: true, busy: false, openAsks: 0, ...over });
const desk = (name: string, over = {}) => ({ workdeskId: "w1", name, active: true, managerId: "m1", folders: [], threads: [thread("a1"), thread("m1")], taskCounts: { needs: 0, working: 0, next: 0, later: 0, done: 0 }, artifactCount: 0, noteCount: 0, openAsks: 0, ...over }) as unknown as MobileWorkdesk;
const host = (hostId: string, over: Partial<RemoteHost> = {}): RemoteHost => ({ hostId, name: hostId, state: "online", grants: ["view", "answer", "drive"], workdesks: [desk(`${hostId} app`)], asks: [], ...over });
const ev = (e: unknown) => e as RemoteEvent;
const message = (id: string, text: string) => ({ id, role: "assistant", parts: [{ type: "text", key: "t", text }] });

test("two hosts with the same workdesk and chat ids never mix", () => {
  const hosts = [host("home"), host("work")];
  assert.equal(findWorkdesk(hosts, { hostId: "work", workdeskId: "w1" })!.workdesk.name, "work app");
  const open = openRemoteChat(openRemote({ hostId: "work", workdeskId: "w1" }), "m1");
  const said = ev({ type: "thread", terminalId: "m1", messages: [message("1", "hi")], running: false, asks: [], activity: null });
  assert.equal(applyRemoteEvent(open, "home", said), open);
  assert.equal(applyRemoteEvent(open, "work", said)!.chat!.messages.length, 1);
  assert.equal(applyRemoteEvent(open, "work", ev({ type: "tasks", workdeskId: "w2", tasks: [] })), open);
});

test("a chat streams in place, and never passes one live message for the whole of it", () => {
  let open: RemoteOpen = openRemoteChat(openRemote({ hostId: "h", workdeskId: "w1" }), "m1");
  const live = (id: string, text: string) => ev({ type: "thread_live", terminalId: "m1", message: message(id, text), running: true });
  assert.equal(applyRemoteEvent(open, "h", live("2", "early")), open);
  open = applyRemoteEvent(open, "h", ev({ type: "thread", terminalId: "m1", messages: [message("1", "a")], running: false, asks: [], activity: null }))!;
  open = applyRemoteEvent(open, "h", live("2", "b"))!;
  open = applyRemoteEvent(open, "h", live("2", "bc"))!;
  assert.deepEqual(open.chat!.messages.map((m) => m.id), ["1", "2"]);
  assert.equal(open.chat!.running, true);
  assert.equal(applyRemoteEvent(open, "h", ev({ type: "turn_ended", terminalId: "m1" }))!.chat!.running, false);
});

test("a workdesk opens on its manager's chat; one with only terminals opens on none", () => {
  assert.equal(firstChat(desk("x"))!.terminalId, "m1");
  assert.equal(firstChat(desk("x", { threads: [thread("a1", { chat: false })] })), null);
});

test("an open workdesk stays while its host sleeps, and goes when it's taken away", () => {
  const open = openRemote({ hostId: "h", workdeskId: "w1" });
  assert.equal(keepOpen(open, [host("h", { state: "asleep" })]), open);
  assert.equal(keepOpen(open, [host("h")]), open);
  assert.equal(keepOpen(open, []), null);
  assert.equal(keepOpen(open, [host("h", { grants: [] })]), null);
  assert.equal(keepOpen(open, [host("h", { workdesks: [desk("other", { workdeskId: "w2" })] })]), null);
});

test("nothing can be sent to a host that's away or didn't allow it", () => {
  assert.equal(canThere(host("h"), "drive"), true);
  assert.equal(canThere(host("h", { state: "asleep" }), "drive"), false);
  assert.equal(canThere(host("h", { grants: ["view"] }), "answer"), false);
});

test("what's asked shows in the workdesk it belongs to", () => {
  const h = host("h", { asks: [{ kind: "approval", terminalId: "m1", requestId: "r" }, { kind: "approval", terminalId: "elsewhere", requestId: "r2" }] as never });
  assert.deepEqual(asksIn(h, h.workdesks[0]).map((a) => a.requestId), ["r"]);
  assert.deepEqual(asksIn(h, h.workdesks[0], "a1"), []);
});

test("a preview shows only pictures it knows", () => {
  const open = { ...openRemote({ hostId: "h", workdeskId: "w1" }), artifact: { ref: { hostId: "h", workdeskId: "w1", entityId: "k" }, preview: { state: "loading" as const } } };
  const preview = (over: object) => applyRemoteEvent(open, "h", ev({ type: "artifact_preview", workdeskId: "w1", key: "k", ...over }))!.artifact!.preview;
  assert.deepEqual(preview({ mime: "image/png", data: "AA" }), { state: "ready", image: "data:image/png;base64,AA" });
  assert.equal(preview({ mime: "image/svg+xml", data: "AA" }).state, "missing");
});

test("words exist in both languages, and no build is badged PROD", () => {
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  const dir = path.join(import.meta.dirname, "../src/remote");
  for (const file of fs.readdirSync(dir)) {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    assert.doesNotMatch(text, /PROD|Sparkle|#[0-9a-fA-F]{3,8}\b/, file);
  }
});

test("the window reaches other hosts only through the preload API", () => {
  const read = (p: string) => fs.readFileSync(path.join(import.meta.dirname, "..", p), "utf8");
  for (const file of fs.readdirSync(path.join(import.meta.dirname, "../src/remote"))) assert.doesNotMatch(read(`src/remote/${file}`), /WebSocket|ipcRenderer|from "electron"|electron\//, file);
  const main = read("electron/main.ts");
  for (const channel of ["mobile:set-grants", "hosts:list", "hosts:command", "hosts:remove"]) {
    const at = main.indexOf(`"${channel}"`);
    assert.ok(at > 0, channel);
    assert.match(main.slice(at, at + 400), /isMainWindowSender/, channel);
  }
});
