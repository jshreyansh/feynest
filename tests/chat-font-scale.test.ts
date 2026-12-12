import test from "node:test";
import assert from "node:assert/strict";
import { chatFontStyle } from "../src/toolbar/chat/ChatTextSize";

const STORAGE_KEY = "feynest-preferences";

function installLocalStorage(initialValue?: string) {
  const backingStore = new Map<string, string>();
  if (initialValue !== undefined) {
    backingStore.set(STORAGE_KEY, initialValue);
  }
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => backingStore.get(k) ?? null,
      setItem: (k: string, v: string) => backingStore.set(k, v),
      removeItem: (k: string) => backingStore.delete(k),
      clear: () => backingStore.clear(),
    },
  });
  return backingStore;
}

test("clampChatFontScale snaps to 10% increments and clamps within 80–160%", async () => {
  installLocalStorage();
  const {
    CHAT_FONT_SCALE_DEFAULT,
    CHAT_FONT_SCALE_MAX,
    CHAT_FONT_SCALE_MIN,
    clampChatFontScale,
  } = await import("../src/stores/preferencesStore.ts?clamp");

  assert.equal(clampChatFontScale(100), CHAT_FONT_SCALE_DEFAULT);
  assert.equal(clampChatFontScale(114), 110);
  assert.equal(clampChatFontScale(116), 120);
  assert.equal(clampChatFontScale(50), CHAT_FONT_SCALE_MIN);
  assert.equal(clampChatFontScale(240), CHAT_FONT_SCALE_MAX);
  assert.equal(clampChatFontScale(Number.NaN), CHAT_FONT_SCALE_DEFAULT);
});

test("preferencesStore steps, persists, and resets chatFontScale cleanly", async () => {
  const backing = installLocalStorage();
  const {
    CHAT_FONT_SCALE_DEFAULT,
    CHAT_FONT_SCALE_MAX,
    usePreferencesStore,
  } = await import("../src/stores/preferencesStore.ts?step");

  const store = usePreferencesStore.getState();
  assert.equal(store.chatFontScale, 100);

  store.stepChatFontScale("in");
  assert.equal(usePreferencesStore.getState().chatFontScale, 110);

  const saved = JSON.parse(backing.get(STORAGE_KEY) ?? "{}") as { chatFontScale?: number };
  assert.equal(saved.chatFontScale, 110);

  store.stepChatFontScale("out");
  store.stepChatFontScale("out");
  assert.equal(usePreferencesStore.getState().chatFontScale, 90);

  store.setChatFontScale(999);
  assert.equal(usePreferencesStore.getState().chatFontScale, CHAT_FONT_SCALE_MAX);

  store.resetChatFontScale();
  assert.equal(usePreferencesStore.getState().chatFontScale, CHAT_FONT_SCALE_DEFAULT);
});

test("chatFontStyle computes scaled CSS typography custom properties", () => {
  const s100 = chatFontStyle(100) as Record<string, string>;
  assert.equal(s100["--chat-scale"], "1");
  assert.equal(s100["--text-sm"], "12px");
  assert.equal(s100["--text-base"], "13px");

  const s130 = chatFontStyle(130) as Record<string, string>;
  assert.equal(s130["--chat-scale"], "1.3");
  assert.equal(s130["--text-sm"], "15.6px");
  assert.equal(s130["--text-base"], "16.9px");
});
