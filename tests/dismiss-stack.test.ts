import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
  getDismissStackDepth,
  isTargetInsideLayerOrAbove,
  registerDismissLayer,
} from "../src/components/ui/dismissStack.ts";

describe("dismissStack", () => {
  const listeners: Record<string, Array<(e: any) => void>> = {};
  const originalWindow = (globalThis as any).window;
  const originalNode = (globalThis as any).Node;

  class FakeNode {
    children: FakeNode[] = [];
    contains(other: unknown): boolean {
      if (other === this) return true;
      return this.children.some((c) => c.contains(other));
    }
  }

  beforeEach(() => {
    listeners.keydown = [];
    listeners.mousedown = [];
    (globalThis as any).Node = FakeNode;
    (globalThis as any).window = {
      addEventListener(type: string, fn: (e: any) => void) {
        (listeners[type] ??= []).push(fn);
      },
      removeEventListener(type: string, fn: (e: any) => void) {
        listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn);
      },
    };
  });

  afterEach(() => {
    (globalThis as any).window = originalWindow;
    (globalThis as any).Node = originalNode;
  });

  it("closes only the topmost layer on Escape and preserves underlying layers", () => {
    const events: string[] = [];
    const panelNode = new FakeNode();
    const dropdownNode = new FakeNode();

    const unsubPanel = registerDismissLayer({
      id: "wire-panel",
      onDismiss: () => events.push("panel"),
      contains: (t) => panelNode.contains(t),
      dismissOnOutsideClick: true,
    });
    const unsubDropdown = registerDismissLayer({
      id: "dropdown",
      onDismiss: () => events.push("dropdown"),
      contains: (t) => dropdownNode.contains(t),
      dismissOnOutsideClick: true,
    });

    assert.equal(getDismissStackDepth(), 2);

    // First Escape closes only the Dropdown
    let stopped = false;
    listeners.keydown[0]({
      key: "Escape",
      preventDefault() {},
      stopPropagation() { stopped = true; },
      stopImmediatePropagation() {},
    });
    assert.equal(stopped, true);
    assert.deepEqual(events, ["dropdown"]);

    unsubDropdown();
    assert.equal(getDismissStackDepth(), 1);

    // Second Escape closes the WirePanel
    listeners.keydown[0]({
      key: "Escape",
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    });
    assert.deepEqual(events, ["dropdown", "panel"]);

    unsubPanel();
    assert.equal(getDismissStackDepth(), 0);
  });

  it("treats clicks inside a portaled Dropdown as inside its parent layer and does not dismiss WirePanel", () => {
    const events: string[] = [];
    const panelNode = new FakeNode();
    const dropdownNode = new FakeNode();
    const optionNode = new FakeNode();
    dropdownNode.children.push(optionNode);

    const unsubPanel = registerDismissLayer({
      id: "wire-panel",
      onDismiss: () => events.push("panel"),
      contains: (t) => panelNode.contains(t),
      dismissOnOutsideClick: true,
    });
    const unsubDropdown = registerDismissLayer({
      id: "dropdown",
      onDismiss: () => events.push("dropdown"),
      contains: (t) => dropdownNode.contains(t),
      dismissOnOutsideClick: true,
    });

    assert.equal(isTargetInsideLayerOrAbove("wire-panel", optionNode as unknown as Node), true);

    // Click inside Dropdown option -> neither closes
    listeners.mousedown[0]({ target: optionNode });
    assert.deepEqual(events, []);

    // Click inside WirePanel outside Dropdown -> only Dropdown closes
    listeners.mousedown[0]({ target: panelNode });
    assert.deepEqual(events, ["dropdown"]);

    unsubDropdown();
    unsubPanel();
  });

  it("blocks Escape when topmost layer canDismiss returns false (e.g. busy ConfirmDialog)", () => {
    const events: string[] = [];
    const modalNode = new FakeNode();
    const confirmNode = new FakeNode();

    const unsubModal = registerDismissLayer({
      id: "settings-modal",
      onDismiss: () => events.push("modal"),
      contains: (t) => modalNode.contains(t),
    });
    const unsubConfirm = registerDismissLayer({
      id: "confirm-dialog",
      onDismiss: () => events.push("confirm"),
      contains: (t) => confirmNode.contains(t),
      canDismiss: () => false,
    });

    listeners.keydown[0]({
      key: "Escape",
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    });
    assert.deepEqual(events, []);

    unsubConfirm();
    unsubModal();
  });
});
