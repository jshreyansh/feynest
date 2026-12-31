/**
 * Mounts the real Changes panel and tag editor. In 0.68.0 a store selector returned a new
 * `[]` on every read when a folder had no review notes, which React answers
 * with an endless re-render (#185) and the whole window went to "Something
 * went wrong". Only mounting it shows that.
 */
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const FOLDER = "/tmp/some-folder";
const DIFF = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-old line
+new line
`;

const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
  url: "http://localhost",
  pretendToBeVisual: true,
});
const g = globalThis as unknown as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
for (const name of ["HTMLElement", "Element", "Node", "CustomEvent", "Event", "localStorage", "MutationObserver", "getComputedStyle"]) {
  g[name] = (dom.window as unknown as Record<string, unknown>)[name];
}
g.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
g.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
g.IS_REACT_ACT_ENVIRONMENT = true;
/** The parts of the bridge a mount touches in passing: subscriptions unsubscribe, the rest resolves to nothing. */
const anyNamespace = new Proxy({}, {
  get: (_target, name) => (String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(undefined)),
});
const bridge: Record<string, unknown> = {
  project: {
    diff: async () => ({
      diff: DIFF,
      files: [{ name: "a.txt", additions: 1, deletions: 1, binary: false, isImage: false, imageOld: null, imageNew: null }],
    }),
  },
  git: { watch: async () => {}, unwatch: async () => {}, onChanged: () => () => {} },
  editor: new Proxy({}, { get: () => async () => [] }),
};
(dom.window as unknown as { feynest: unknown }).feynest = new Proxy(bridge, {
  get: (target, name) => target[String(name)] ?? anyNamespace,
});

after(() => dom.window.close());

async function mount(element: import("react").ReactElement): Promise<{ text: () => string; unmount: () => Promise<void> }> {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(element);
  });
  return {
    text: () => document.body.textContent ?? "",
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

test("the Changes panel opens on a folder with changes and no review notes", async () => {
  const { createElement } = await import("react");
  const { DiffContent } = await import("../src/components/RightPanel/DiffContent");
  const view = await mount(createElement(DiffContent, { worktreePath: FOLDER, isGitRepo: true }));
  assert.match(view.text(), /a\.txt/);
  await view.unmount();
});

test("the Changes panel opens with no folder chosen", async () => {
  const { createElement } = await import("react");
  const { DiffContent } = await import("../src/components/RightPanel/DiffContent");
  const view = await mount(createElement(DiffContent, { worktreePath: null, isGitRepo: true }));
  await view.unmount();
});

test("the tag editor opens for a terminal with no tags", async () => {
  const { createElement } = await import("react");
  const { TagManager } = await import("../src/terminal/TagManager");
  const view = await mount(
    createElement(TagManager, { projectId: "p", worktreeId: "w", terminalId: "none", clientX: 0, clientY: 0, onClose: () => {} }),
  );
  await view.unmount();
});
