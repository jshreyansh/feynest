import { describe, it } from "node:test";
import assert from "node:assert/strict";

// Provide minimal localStorage mock before importing store modules.
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  get length() {
    return store.size;
  },
  clear() {
    store.clear();
  },
  getItem(key: string) {
    return store.get(key) ?? null;
  },
  key(index: number) {
    return Array.from(store.keys())[index] ?? null;
  },
  removeItem(key: string) {
    store.delete(key);
  },
  setItem(key: string, value: string) {
    store.set(key, String(value));
  },
};

const { resolveZoomTarget } = await import("../src/hooks/zoomTarget");
type Input = Parameters<typeof resolveZoomTarget>[0];

function base(overrides: Partial<Input> = {}): Input {
  return {
    mode: "canvas",
    targetInsideChat: false,
    targetBrowserCardId: null,
    editableTarget: false,
    lastSurface: { kind: "canvas" },
    anyChatVisible: true,
    fullScreenChatOverlay: false,
    focusedBrowserCardId: null,
    gridOpenBrowserCardId: null,
    gridChatTabVisible: false,
    isManagedBrowserCard: (id) => id === "b1" || id === "b2",
    ...overrides,
  };
}

describe("resolveZoomTarget", () => {
  it("zooms chat when typing inside a chat composer or editable chat card", () => {
    assert.deepEqual(
      resolveZoomTarget(base({ targetInsideChat: true, editableTarget: true })),
      { kind: "chat" },
    );
  });

  it("never hijacks ⌘+/⌘−/⌘0 from non-chat editable targets (xterm, Monaco, notes)", () => {
    assert.deepEqual(
      resolveZoomTarget(
        base({
          editableTarget: true,
          targetInsideChat: false,
          lastSurface: { kind: "chat" },
        }),
      ),
      { kind: "none" },
    );
  });

  describe("Canvas mode with Manager Chat + Browser + Canvas all visible", () => {
    it("zooms Chat when user last clicked inside chat messages or TaskTray", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "canvas",
            lastSurface: { kind: "chat" },
            focusedBrowserCardId: "b1",
          }),
        ),
        { kind: "chat" },
      );
    });

    it("zooms Browser when user last clicked a managed browser card", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "canvas",
            lastSurface: { kind: "browser", cardId: "b1" },
          }),
        ),
        { kind: "browser", cardId: "b1" },
      );
    });

    it("zooms Canvas when user last clicked canvas background (even if a browser card is still selected)", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "canvas",
            lastSurface: { kind: "canvas" },
            focusedBrowserCardId: "b1",
          }),
        ),
        { kind: "canvas" },
      );
    });

    it("falls back to Canvas if lastSurface was chat but chat is no longer visible", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "canvas",
            lastSurface: { kind: "chat" },
            anyChatVisible: false,
          }),
        ),
        { kind: "canvas" },
      );
    });

    it("always zooms Chat when full-screen Manager Chat or Sessions overlay is open", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "canvas",
            lastSurface: { kind: "canvas" },
            fullScreenChatOverlay: true,
          }),
        ),
        { kind: "chat" },
      );
    });
  });

  describe("Grid mode (Canvas is hidden and must NEVER be zoomed)", () => {
    it("zooms Chat when Docked Manager Chat + Browser tab are open and user last clicked Chat", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "grid",
            lastSurface: { kind: "chat" },
            gridOpenBrowserCardId: "b1",
          }),
        ),
        { kind: "chat" },
      );
    });

    it("zooms Browser when Docked Manager Chat + Browser tab are open and user last clicked Browser or tab chrome", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "grid",
            lastSurface: { kind: "browser", cardId: "b1" },
            gridOpenBrowserCardId: "b1",
          }),
        ),
        { kind: "browser", cardId: "b1" },
      );
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "grid",
            lastSurface: { kind: "grid-other" },
            gridOpenBrowserCardId: "b1",
          }),
        ),
        { kind: "browser", cardId: "b1" },
      );
    });

    it("zooms Chat when Grid Agent Chat tab is active regardless of which pane was clicked", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "grid",
            lastSurface: { kind: "grid-other" },
            gridChatTabVisible: true,
          }),
        ),
        { kind: "chat" },
      );
    });

    it("returns none (never zooms hidden Canvas) on Grid Overview/Tasks/Notes/Terminal pane", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "grid",
            lastSurface: { kind: "grid-other" },
            gridOpenBrowserCardId: null,
            gridChatTabVisible: false,
          }),
        ),
        { kind: "none" },
      );
      // Even if lastSurface was still "canvas" from before switching to Grid:
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "grid",
            lastSurface: { kind: "canvas" },
            gridOpenBrowserCardId: null,
            gridChatTabVisible: false,
          }),
        ),
        { kind: "none" },
      );
    });

    it("still zooms Manager Chat on Grid Overview if user clicked inside Manager Chat", () => {
      assert.deepEqual(
        resolveZoomTarget(
          base({
            mode: "grid",
            lastSurface: { kind: "chat" },
            anyChatVisible: true,
            gridOpenBrowserCardId: null,
            gridChatTabVisible: false,
          }),
        ),
        { kind: "chat" },
      );
    });
  });
});
