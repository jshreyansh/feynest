import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createElement, useRef, act } from "react";
import { createRoot } from "react-dom/client";
import { useNavigationPreview } from "../src/workdesk/useNavigationPreview";

test("mouse selection releases the preview on leave; keyboard focus retains it until Escape or blur", async () => {
  const dom = new JSDOM('<div id="root"></div><button id="outside">Outside</button>', { url: "https://feynest.local" });
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true });
  }
  function Harness() {
    const nav = useRef<HTMLElement>(null);
    const preview = useNavigationPreview(nav);
    return createElement("nav", { ref: nav, ...preview.events, "data-expanded": preview.visible, onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Escape") { nav.current?.querySelector<HTMLButtonElement>("button")?.focus(); preview.dismiss(); }
    } }, createElement("button", null, "Overview"), createElement("button", null, "Tab"));
  }
  const root = createRoot(document.getElementById("root")!);
  try {
    await act(() => root.render(createElement(Harness)));
    const nav = document.querySelector("nav")!;
    const [overview, tab] = [...nav.querySelectorAll("button")];
    const outside = document.getElementById("outside")!;
    const expanded = () => nav.getAttribute("data-expanded") === "true";
    const enter = () => nav.dispatchEvent(new dom.window.MouseEvent("mouseover", { bubbles: true, relatedTarget: outside }));
    const leave = () => nav.dispatchEvent(new dom.window.MouseEvent("mouseout", { bubbles: true, relatedTarget: outside }));
    const pointer = (target: Element) => target.dispatchEvent(new dom.window.Event("pointerdown", { bubbles: true }));
    const key = (target: Element, value: string) => target.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: value, bubbles: true }));
    await act(() => { enter(); pointer(tab); tab.focus(); tab.click(); });
    assert.equal(expanded(), true, "mouse hover opens preview");
    await act(() => leave());
    assert.equal(document.activeElement, tab, "clicked tab keeps ordinary DOM focus");
    assert.equal(expanded(), false, "ordinary pointer focus must not pin preview");

    await act(() => { outside.focus(); key(outside, "Tab"); overview.focus(); });
    assert.equal(expanded(), true, "keyboard entry opens preview without hover");
    await act(() => { key(overview, "ArrowDown"); tab.focus(); });
    assert.equal(expanded(), true, "keyboard movement inside rail retains preview");
    await act(() => key(tab, "Escape"));
    assert.equal(document.activeElement, overview);
    assert.equal(expanded(), false, "Escape dismisses while retaining safe rail focus");
    await act(() => { key(overview, "Tab"); tab.focus(); });
    assert.equal(expanded(), true);
    await act(() => outside.focus());
    assert.equal(expanded(), false, "focus leaving rail closes keyboard preview");

    await act(() => { key(outside, "Tab"); tab.focus(); });
    assert.equal(expanded(), true);
    await act(() => { enter(); pointer(tab); tab.click(); leave(); });
    assert.equal(document.activeElement, tab);
    assert.equal(expanded(), false, "pointer interaction on already focused tab clears keyboard retention");
  } finally {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
