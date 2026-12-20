import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { findViewedImage, viewedImagePath } from "../shared/viewed-image";
import { ViewedImages } from "../electron/manager-chat/viewed-images";
import { createCodexStreamState, parseCodexMessage } from "../shared/chat-stream-codex";
import type { ChatEvent } from "../shared/chat-events";
import type { TimelineEvent } from "../shared/sessions";
import { timelineToChatEvents } from "../shared/chat-history";

test("a view tool counts whatever the path; a Read only for a picture", () => {
  assert.equal(viewedImagePath("ViewImage", { path: "/tmp/f023.jpg" }), "/tmp/f023.jpg");
  assert.equal(viewedImagePath("ViewImage", { path: "/tmp/frame" }), "/tmp/frame");
  assert.equal(viewedImagePath("Read", { file_path: "/Users/a/shot.PNG" }), "/Users/a/shot.PNG");
  assert.equal(viewedImagePath("Read", { filePath: "/Users/a/render.webp" }), "/Users/a/render.webp");
  assert.equal(viewedImagePath("read_file", { Path: "/Users/a/shot.png" }), "/Users/a/shot.png");
  assert.equal(viewedImagePath("read_file", { Path: "/Users/a/notes.md" }), null);
  assert.equal(viewedImagePath("Read", { file_path: "/Users/a/notes.md" }), null);
  assert.equal(viewedImagePath("Edit", { file_path: "/Users/a/shot.png" }), null);
  assert.equal(viewedImagePath("Shell", { command: "open /tmp/a.png" }), null);
});

test("only an absolute path counts", () => {
  assert.equal(viewedImagePath("ViewImage", { path: "f023.jpg" }), null);
  assert.equal(viewedImagePath("Read", { file_path: "../a.png" }), null);
  assert.equal(viewedImagePath("Read", {}), null);
  assert.equal(viewedImagePath("Read", null), null);
});

test("a call is found by its id, with Claude's input streamed in pieces", () => {
  const events: ChatEvent[] = [
    { kind: "block_start", key: "m1:0", block: "tool", toolCallId: "toolu_1", toolName: "Read" },
    { kind: "tool_input_delta", key: "m1:0", json: '{"file_path":"/tmp/' },
    { kind: "tool_input_delta", key: "m1:0", json: 'a.png"}' },
    { kind: "block_done", key: "m1:0" },
    // The same key in a later turn is a different call.
    { kind: "block_start", key: "m1:0", block: "tool", toolCallId: "toolu_2", toolName: "Read" },
    { kind: "block_done", key: "m1:0", input: { file_path: "/tmp/b.md" } },
  ];
  assert.equal(findViewedImage(events, "toolu_1"), "/tmp/a.png");
  assert.equal(findViewedImage(events, "toolu_2"), null);
  assert.equal(findViewedImage(events, "toolu_9"), null);
});

test("Codex's imageView item reads as a ViewImage call main can find", () => {
  const state = createCodexStreamState();
  const item = { type: "imageView", id: "iv_1", path: "/private/tmp/feynest-city-review/f023.jpg" };
  const events = [
    ...parseCodexMessage(state, { method: "item/started", params: { item } }),
    ...parseCodexMessage(state, { method: "item/completed", params: { item } }),
  ] as ChatEvent[];
  assert.equal(findViewedImage(events, "iv_1"), "/private/tmp/feynest-city-review/f023.jpg");
});

test("a held picture is served by id, and one that's gone says so", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viewed-"));
  const file = path.join(dir, "shot.png");
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const held = new ViewedImages();
  const found = held.hold(file);
  assert.equal(found.status, "ok");
  if (found.status !== "ok") return;
  assert.equal(found.drawable, true);
  assert.equal(held.pathFor(found.id), fs.realpathSync(file));
  assert.equal(held.hold(file).status === "ok" && (held.hold(file) as { id: string }).id, found.id);
  assert.equal(held.pathFor("not-an-id"), null);
  fs.rmSync(file);
  assert.equal(held.pathFor(found.id), null);
  assert.deepEqual(held.hold(file), { status: "missing", name: "shot.png", path: file });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("from history, a view just after the agent's text keeps its own block, so the card isn't lost", () => {
  const events = timelineToChatEvents([
    { type: "user_prompt", index: 0, timestamp: "2026-12-07T03:48:50Z", textPreview: "Look at these" },
    { type: "assistant_text", index: 1, timestamp: "2026-12-07T03:48:51Z", textPreview: "I'll view them in order." },
    { type: "tool_use", index: 2, timestamp: "2026-12-07T03:48:53Z", toolName: "exec", textPreview: 'const r = await tools.view_image({path:"/r/render-a.png"}); image(r.image_url);' },
    { type: "tool_result", index: 3, timestamp: "2026-12-07T03:48:54Z", textPreview: "Script completed" },
  ] as TimelineEvent[]);
  const starts = events.filter((e) => e.kind === "block_start");
  assert.equal(new Set(starts.map((e) => e.key)).size, starts.length);
  const call = starts.find((e) => e.kind === "block_start" && e.block === "tool");
  assert.ok(call && call.kind === "block_start" && call.toolCallId);
  assert.equal(findViewedImage(events, call.toolCallId!), "/r/render-a.png");
});
