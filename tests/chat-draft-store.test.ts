import test from "node:test";
import assert from "node:assert/strict";
import type { ChatAttachmentInfo } from "../shared/chat-events";
import { flushChatDraftPersistence, useChatDraftStore } from "../src/stores/chatDraftStore";
import { forgetManagerChat } from "../src/stores/managerChatStore";

function sampleAttachment(id: string, name = `${id}.png`): ChatAttachmentInfo {
  return {
    id,
    name,
    path: `/tmp/${name}`,
    kind: "image",
    size: 1024,
  };
}

function resetStore(): void {
  useChatDraftStore.setState({ texts: {}, attachments: {}, busyCounts: {} });
}

function withWebStorage(run: (local: Map<string, string>, session: Map<string, string>) => void): void {
  const local = new Map<string, string>();
  const session = new Map<string, string>();
  const prevLocal = (globalThis as { localStorage?: unknown }).localStorage;
  const prevSession = (globalThis as { sessionStorage?: unknown }).sessionStorage;
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
  };
  (globalThis as { sessionStorage?: unknown }).sessionStorage = {
    getItem: (k: string) => session.get(k) ?? null,
    setItem: (k: string, v: string) => void session.set(k, v),
  };
  try {
    run(local, session);
  } finally {
    (globalThis as { localStorage?: unknown }).localStorage = prevLocal;
    (globalThis as { sessionStorage?: unknown }).sessionStorage = prevSession;
  }
}

test("drafts and attachments stay isolated per chat id and survive switches", () => {
  resetStore();
  const store = useChatDraftStore.getState();

  store.setText("term-a", "Draft for A");
  store.appendAttachments("term-a", [sampleAttachment("att-1")]);
  store.setText("term-b", "Draft for B");
  store.appendAttachments("term-b", [sampleAttachment("att-2")]);

  assert.equal(useChatDraftStore.getState().texts["term-a"], "Draft for A");
  assert.equal(useChatDraftStore.getState().texts["term-b"], "Draft for B");
  assert.deepEqual(
    useChatDraftStore.getState().attachments["term-a"]?.map((a) => a.id),
    ["att-1"],
  );
  assert.deepEqual(
    useChatDraftStore.getState().attachments["term-b"]?.map((a) => a.id),
    ["att-2"],
  );

  // Clearing one chat leaves the other intact.
  store.clearDraft("term-a");
  assert.equal(useChatDraftStore.getState().texts["term-a"], undefined);
  assert.equal(useChatDraftStore.getState().attachments["term-a"], undefined);
  assert.equal(useChatDraftStore.getState().texts["term-b"], "Draft for B");
  assert.deepEqual(
    useChatDraftStore.getState().attachments["term-b"]?.map((a) => a.id),
    ["att-2"],
  );
});

test("functional text updaters append cleanly and empty text removes the key", () => {
  resetStore();
  const store = useChatDraftStore.getState();
  store.setText("term-1", "First line");
  store.setText("term-1", (prev) => `${prev}\nSecond line`);
  assert.equal(useChatDraftStore.getState().texts["term-1"], "First line\nSecond line");

  store.setText("term-1", "");
  assert.equal("term-1" in useChatDraftStore.getState().texts, false);
});

test("attachments deduplicate by id, cap at max, and remove cleanly", () => {
  resetStore();
  const store = useChatDraftStore.getState();
  const a1 = sampleAttachment("att-1");
  const a2 = sampleAttachment("att-2");
  const a3 = sampleAttachment("att-3");

  store.appendAttachments("term-1", [a1, a2], 2);
  store.appendAttachments("term-1", [a2, a3], 2);
  assert.deepEqual(
    useChatDraftStore.getState().attachments["term-1"]?.map((a) => a.id),
    ["att-1", "att-2"],
  );

  store.removeAttachment("term-1", "att-1");
  assert.deepEqual(
    useChatDraftStore.getState().attachments["term-1"]?.map((a) => a.id),
    ["att-2"],
  );

  store.removeAttachment("term-1", "att-2");
  assert.equal("term-1" in useChatDraftStore.getState().attachments, false);
});

test("attach busy count is ref-counted per chat", () => {
  resetStore();
  const store = useChatDraftStore.getState();
  store.beginAttach("term-1");
  store.beginAttach("term-1");
  assert.equal(useChatDraftStore.getState().busyCounts["term-1"], 2);
  store.endAttach("term-1");
  assert.equal(useChatDraftStore.getState().busyCounts["term-1"], 1);
  store.endAttach("term-1");
  assert.equal("term-1" in useChatDraftStore.getState().busyCounts, false);
});

test("forgetManagerChat drops stored draft and attachments for closed terminal", () => {
  resetStore();
  const store = useChatDraftStore.getState();
  store.setText("term-closed", "Unsent words");
  store.appendAttachments("term-closed", [sampleAttachment("att-9")]);

  forgetManagerChat("term-closed");
  assert.equal(useChatDraftStore.getState().texts["term-closed"], undefined);
  assert.equal(useChatDraftStore.getState().attachments["term-closed"], undefined);
});

test("flushChatDraftPersistence writes text to localStorage and attachments to sessionStorage", () => {
  withWebStorage((local, session) => {
    resetStore();
    const store = useChatDraftStore.getState();
    store.setText("term-persist", "Keep me across switches");
    store.appendAttachments("term-persist", [sampleAttachment("att-p1", "spec.png")]);
    flushChatDraftPersistence();

    const savedTexts = JSON.parse(local.get("feynest.chatDrafts.v1") ?? "{}") as Record<string, string>;
    const savedAtts = JSON.parse(session.get("feynest.chatDraftAttachments.v1") ?? "{}") as Record<string, ChatAttachmentInfo[]>;
    assert.equal(savedTexts["term-persist"], "Keep me across switches");
    assert.equal(savedAtts["term-persist"]?.[0]?.id, "att-p1");

    store.clearDraft("term-persist");
    const afterClearTexts = JSON.parse(local.get("feynest.chatDrafts.v1") ?? "{}") as Record<string, string>;
    const afterClearAtts = JSON.parse(session.get("feynest.chatDraftAttachments.v1") ?? "{}") as Record<string, ChatAttachmentInfo[]>;
    assert.equal(afterClearTexts["term-persist"], undefined);
    assert.equal(afterClearAtts["term-persist"], undefined);
  });
});
