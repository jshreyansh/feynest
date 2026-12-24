import test from "node:test";
import assert from "node:assert/strict";
import { WorkdeskReplyTracker } from "../electron/workdesk-bridge/reply-tracker";

test("explicit reply correlation selects the requested card and retains it until acknowledged", () => {
  const tracker = new WorkdeskReplyTracker({ onReply: () => {}, onFailure: () => {} });
  for (const cardId of ["first", "second"]) tracker.track({ cardId, fromWorkdeskId: "a", fromLabel: "A", toWorkdeskId: "b", toLabel: "B", targetManagerId: "b", sentAt: 0 });
  assert.equal(tracker.consumeExplicitReply("b", "a", "second", true)?.cardId, "second");
  assert.equal(tracker.consumeExplicitReply("b", "a", "second", true)?.cardId, "second");
  tracker.untrack("b", "second");
  assert.equal(tracker.peek("b")?.cardId, "first");
  assert.equal(tracker.consumeExplicitReply("b", "a", "missing"), null);
});

test("failed chat answer delivery leaves the pending request available for retry", async () => {
  let fail = true;
  const tracker = new WorkdeskReplyTracker({ onReply: async () => { if (fail) throw new Error("offline"); }, onFailure: () => {} });
  tracker.track({ cardId: "c", fromWorkdeskId: "a", fromLabel: "A", toWorkdeskId: "b", toLabel: "B", targetManagerId: "b", sentAt: 0 });
  await assert.rejects(tracker.onChatTurnEnded("b", () => ({ seenPrompt: true, text: "answer" })), /offline/);
  assert.equal(tracker.hasPending("b"), true);
  fail = false;
  assert.equal(await tracker.onChatTurnEnded("b", () => ({ seenPrompt: true, text: "answer" })), true);
  assert.equal(tracker.hasPending("b"), false);
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { ArtifactService } from "../electron/artifacts";
import { ArtifactTools } from "../electron/artifact-tools";
import { createArtifact, readManifest, writeManifest } from "../electron/artifact-store";
import { WorkdeskLinkStore } from "../electron/workdesk-bridge/link-store";
import { WorkdeskBridgeService } from "../electron/workdesk-bridge/bridge-service";

test("copy_from rejects another workdesk folder even when listed in the global inventory", (t) => {
  const root = fs.mkdtempSync(path.join(process.cwd(), ".phase0-copy-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const own = path.join(root, "own"), other = path.join(root, "other");
  fs.mkdirSync(own); fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "private.txt"), "private");
  fs.writeFileSync(path.join(own, "own.txt"), "own");
  const service = new ArtifactService({ feynestDir: path.join(root, "state"), workdeskIds: () => ["a", "b"], places: id => [{ path: id === "a" ? own : other, label: id }], onChanged: () => {}, watch: false });
  t.after(() => service.close());
  const tools = new ArtifactTools({ service, workdeskFolders: () => [own, other], capture: async () => Buffer.alloc(0), thumbnail: async () => true });
  const caller = { id: "agent", workdesk: "a", worktree: own };
  assert.throws(() => tools.files(caller, [{ path: "copy.txt", copy_from: path.join(other, "private.txt") }]), /this workdesk's folders/);
  assert.equal(tools.files(caller, [{ path: "copy.txt", copy_from: path.join(own, "own.txt") }]).length, 1);
});

test("history cap preserves more than 200 active link conversations", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "phase0-links-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const service = new WorkdeskBridgeService({ linkStore: new WorkdeskLinkStore(path.join(root, "links.json")), listLocalWorkdesks: () => ["a", "b"].map(id => ({ id, name: id, status: "online" })), deliverToManager: async () => ({ status: "working" }) });
  service.createLink({ fromWorkdeskId: "a", partner: { hostId: "self", workdeskId: "b" }, userApproved: true });
  for (let i = 0; i < 205; i++) await service.sendMessage({ fromWorkdeskId: "a", to: { hostId: "self", workdeskId: "b" }, body: `request ${i}` });
  assert.equal(service.listMessages("a").length, 205);
  const completed = service.listMessages("a")[0];
  service.recordReply(completed.id, "done");
  await service.sendMessage({ fromWorkdeskId: "a", to: { hostId: "self", workdeskId: "b" }, body: "next" });
  assert.equal(service.listMessages("a").length, 205);
  assert.ok(service.listMessages("a").every(card => card.status === "working"));
});

test("checkedVersion cannot mark a newer version than the one inspected", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "phase0-cas-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const output = path.join(root, "check.cjs");
  await build({ entryPoints: [path.resolve("electron/artifact-check.ts")], bundle: true, platform: "node", format: "cjs", outfile: output, plugins: [{ name: "electron-stub", setup(builder) { builder.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "stub" })); builder.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const BrowserWindow = class {}; export const session = {};" })); } }] });
  const { createRequire } = await import("node:module");
  const { markCheckedVersion } = createRequire(import.meta.url)(output);
  const made = await createArtifact(root, { title: "CAS", files: [{ path: "index.html", text: "ok" }], by: { agent: "test" } });
  const manifest = (await readManifest(made.dir))!;
  const checked = manifest.version;
  manifest.version++;
  await writeManifest(made.dir, manifest);
  await markCheckedVersion(made.dir, checked);
  assert.notEqual((await readManifest(made.dir))!.checkedVersion, manifest.version);
  await markCheckedVersion(made.dir, manifest.version);
  assert.equal((await readManifest(made.dir))!.checkedVersion, manifest.version);
});
