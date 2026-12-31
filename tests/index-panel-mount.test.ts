/**
 * Mounts the real index panel and left rail over a workdesk with chats,
 * terminals, worktrees and past sessions, and uses them: the lists fold and
 * still say what's in them, More holds the places that left the bar, and a
 * right-click on a rail icon lists what's open.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { JSDOM } from "jsdom";

// Pictures and styles load as nothing here.
registerHooks({
  resolve: (specifier, context, next) =>
    /\.(png|svg|css|webp|jpg)(\?.*)?$/.test(specifier) ? { url: 'data:text/javascript,export default "x"', shortCircuit: true } : next(specifier, context),
});

const DESK = "desk";
const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost", pretendToBeVisual: true });
const g = globalThis as unknown as Record<string, unknown>;
g.window = dom.window;
g.document = dom.window.document;
for (const name of ["HTMLElement", "Element", "Node", "CustomEvent", "Event", "MouseEvent", "localStorage", "MutationObserver", "getComputedStyle"]) {
  g[name] = (dom.window as unknown as Record<string, unknown>)[name];
}
g.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
g.cancelAnimationFrame = dom.window.cancelAnimationFrame.bind(dom.window);
const resizeCallbacks = new Set<() => void>();
g.ResizeObserver = class {
  constructor(private callback: () => void) { resizeCallbacks.add(callback); }
  observe() {} unobserve() {}
  disconnect() { resizeCallbacks.delete(this.callback); }
};
g.IS_REACT_ACT_ENVIRONMENT = true;

const loose = new Proxy({}, { get: (_t, name) => (String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(undefined)) });
const having = (parts: Record<string, unknown>) => new Proxy(parts, { get: (t, name) => t[String(name)] ?? (loose as Record<string, unknown>)[String(name)] });
const bridge: Record<string, unknown> = {
  app: having({ platform: "darwin" }),
  chat: having({ openAsks: async () => [] }),
  editor: new Proxy({}, { get: () => async () => [] }),
  git: having({ isRepo: async (path: string) => path !== "/w/notes" }),
  artifacts: having({ list: async () => [] }),
  project: having({ diff: async (path: string) => ({ diff: "", files: path === "/w/app" ? [{ name: "a", additions: 1270, deletions: 4 }] : [] }) }),
  search: having({
    listSessionsPage: async () => ({
      entries: [{ sessionId: "old", provider: "codex", projectDir: "/w/app", filePath: "/s/old", firstPrompt: "An old audit", startedAt: "2026-12-01T10:00:00Z", lastActivityAt: "2026-12-01T11:00:00Z", estimatedMessageCount: 9 }],
      total: 1,
    }),
  }),
};
(dom.window as unknown as { feynest: unknown }).feynest = new Proxy(bridge, { get: (t, name) => t[String(name)] ?? loose });

let act: typeof import("react").act;
let root: import("react-dom/client").Root;
const $$ = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const panel = () => document.querySelector<HTMLElement>("nav")!;
const railIcon = (label: string) => $$("[data-rail] button").find((b) => b.getAttribute("aria-label")?.startsWith(label))!;
const heading = (label: string) => $$("nav .tc-nl-head").find((b) => b.querySelector(".tc-nl-name")?.textContent === label)!;
const rows = (within: ParentNode) => [...within.querySelectorAll(".tc-nl-row .tc-nl-name")].map((x) => x.textContent);
const fire = (el: HTMLElement, type: "click" | "contextmenu") =>
  act(async () => void el.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, cancelable: true })));
const menu = () => document.querySelector<HTMLElement>("[role=menu]");
const escape = () => act(async () => void menu()?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })));

before(async () => {
  const { useProjectStore } = await import("../src/stores/projectStore");
  const { useCanvasRegistryStore } = await import("../src/stores/canvasRegistryStore");
  const { useTerminalRuntimeStore } = await import("../src/terminal/terminalRuntimeStore");
  const { useDockStore } = await import("../src/stores/dockStore");
  const { useThemeStore } = await import("../src/stores/themeStore");
  useThemeStore.getState();
  const term = (id: string, type: string, name: string) => ({ id, type, title: type === "shell" ? "Terminal" : type, agentName: type === "shell" ? undefined : name, minimized: false, focused: false, ptyId: 1, status: "running", x: 0, y: 0, width: 1, height: 1, tags: [] });
  useProjectStore.setState({
    projects: [{
      id: "p", name: "app", path: "/w/app",
      worktrees: [
        { id: "w", name: "main", path: "/w/app", isPrimary: true, terminals: [term("m", "claude", "The manager"), term("c1", "claude", "Import files"), term("c2", "claude", "Quiet one"), term("s1", "shell", ""), term("s2", "shell", "")] },
        { id: "w2", name: "feat/search", path: "/w/search", terminals: [] },
      ],
    }],
  } as never);
  useCanvasRegistryStore.setState((s) => ({ activeCanvasId: DESK, canvases: [{ ...s.canvases[0], id: DESK, name: "Desk", workspaceManagerTerminalId: "m" }] }) as never);
  const telemetry = (more: object) => ({ telemetry: { pty_alive: true, turn_state: "turn_complete", derived_status: "idle", ...more } });
  useTerminalRuntimeStore.setState({
    terminals: { m: telemetry({}), c1: telemetry({ turn_state: "awaiting_input" }), c2: telemetry({}), s1: telemetry({ turn_state: "unknown", foreground_tool: "node /x/.bin/vite --port 1" }), s2: telemetry({ turn_state: "unknown" }) },
  } as never);
  useDockStore.setState({ pinned: ["claude", "opencode"] });

  const react = await import("react");
  act = react.act;
  const { createRoot } = await import("react-dom/client");
  const { ChatList } = await import("../src/toolbar/ChatList");
  const { LeftRail } = await import("../src/toolbar/LeftRail");
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(react.createElement(react.Fragment, null, react.createElement(LeftRail), react.createElement(ChatList))));
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
});

after(async () => {
  if (root) await act(async () => root.unmount());
  dom.window.close();
});

test("an open folder has named places, then its chats, terminals and worktrees", () => {
  const places = $$("nav .tc-nl-tool").map((b) => b.lastElementChild?.textContent);
  assert.deepEqual(places, ["Files", "Changes", "Artifacts", "More"]);
  assert.match($$("nav .tc-nl-tool")[1].textContent ?? "", /\+1\.2k −4/);
  // The button has room for a short count; pointing at it gives the whole one.
  assert.match($$("nav .tc-nl-tool")[1].title, /\+1270 −4/);
  assert.deepEqual($$("nav .tc-nl-head .tc-nl-name").map((x) => x.textContent), ["Chats", "Settled", "Terminals", "Worktrees"]);
  // What needs you is first; the manager has its own row; worktrees and archived chats wait folded.
  assert.deepEqual(rows(panel()), ["Import files", "Quiet one", "Terminal 1", "Terminal 2"]);
  assert.match(panel().textContent ?? "", /vite/);
});

test("a folded list still says how many and what needs you, and stays folded", async () => {
  await fire(heading("Chats"), "click");
  assert.deepEqual(rows(panel()), ["Terminal 1", "Terminal 2"]);
  assert.equal(heading("Chats").getAttribute("aria-expanded"), "false");
  assert.ok(heading("Chats").querySelector("[data-mark=need]"));
  assert.match(heading("Chats").textContent ?? "", /2$/);
  assert.match(localStorage.getItem(`feynest-nav-lists-open:v1:${DESK}`) ?? "", /"chats:p":false/);
  await fire(heading("Chats"), "click");
});

test("settled chats and worktrees unfold where they are", async () => {
  await fire(heading("Settled"), "click");
  await fire(heading("Worktrees"), "click");
  assert.deepEqual(rows(panel()), ["Import files", "Quiet one", "An old audit", "Terminal 1", "Terminal 2", "feat/search"]);
});

test("settling a live chat moves it to Settled and Restore brings it back", async () => {
  const row = $$("nav .tc-nl-row").find((x) => x.querySelector(".tc-nl-name")?.textContent === "Quiet one")!;
  const settleBtn = row.parentElement!.querySelector<HTMLElement>(".tc-nl-acts button")!;
  assert.equal(settleBtn.textContent, "Settle");
  await fire(settleBtn, "click");
  assert.match(heading("Settled").textContent ?? "", /2$/);
  const settledRow = $$("nav .tc-nl-row").find((x) => x.querySelector(".tc-nl-name")?.textContent === "Quiet one")!;
  assert.ok(settledRow.hasAttribute("data-dim"));
  const restoreBtn = settledRow.parentElement!.querySelector<HTMLElement>(".tc-nl-acts button")!;
  assert.equal(restoreBtn.textContent, "Restore");
  await fire(restoreBtn, "click");
  assert.match(heading("Settled").textContent ?? "", /1$/);
  const restoredRow = $$("nav .tc-nl-row").find((x) => x.querySelector(".tc-nl-name")?.textContent === "Quiet one")!;
  assert.equal(restoredRow.hasAttribute("data-dim"), false);
});

test("More holds the places that aren't on the bar, and unfolds the folder's actions", async () => {
  await fire($$("nav .tc-nl-tool")[3], "click");
  assert.deepEqual([...menu()!.querySelectorAll("[role=menuitem]")].map((x) => x.textContent), ["Memory", "History", "Actions", "Folder settings"]);
  await fire(menu()!.querySelectorAll<HTMLElement>("[role=menuitem]")[2], "click");
  assert.equal(menu(), null);
  assert.ok(heading("Actions"));
  await fire(heading("Actions"), "click");
  assert.equal(heading("Actions"), undefined);
});

test("a rail icon's list has what's open, what needs you first, then start and unpin", async () => {
  const claude = railIcon("Start Claude Code");
  assert.match(claude.getAttribute("aria-label") ?? "", /2 open/);
  await fire(claude, "contextmenu");
  assert.deepEqual(rows(menu()!), ["Import files", "Quiet one"]);
  assert.deepEqual([...menu()!.querySelectorAll(".tc-nl-foot")].map((x) => x.textContent), ["Start another", "Unpin from the rail"]);
  await escape();
  assert.equal(menu(), null);
});

test("clicking an agent that's open lists it above the ways to start another", async () => {
  await fire(railIcon("Start Claude Code"), "click");
  assert.deepEqual(rows(menu()!), ["Import files", "Quiet one"]);
  assert.match(menu()!.textContent ?? "", /Start another/);
  assert.equal(menu()!.querySelector(".tc-ap-subhead"), null, "launch choices wait for Start another");
  const start = [...menu()!.querySelectorAll<HTMLElement>(".tc-nl-foot")].find((x) => x.textContent === "Start another")!;
  await fire(start, "click");
  assert.ok(menu(), "launch choices open after Start another");
  assert.deepEqual(rows(menu()!), [], "open rows give way to the launch step");
  await escape();
});

test("open terminals show on the rail without being pinned, and can be kept", async () => {
  const { useDockStore } = await import("../src/stores/dockStore");
  const terminal = railIcon("Add Terminal");
  await fire(terminal, "contextmenu");
  assert.deepEqual(rows(menu()!), ["Terminal 1", "Terminal 2"]);
  const keep = [...menu()!.querySelectorAll<HTMLElement>(".tc-nl-foot")].at(-1)!;
  assert.equal(keep.textContent, "Keep on the rail");
  await fire(keep, "click");
  assert.deepEqual(useDockStore.getState().pinned, ["claude", "opencode", "shell"]);
  assert.equal($$("[data-rail] button").filter((b) => b.getAttribute("aria-label")?.startsWith("Add Terminal")).length, 1);
});

test("Memory and Usage sit at the foot, between the view switch and Settings", () => {
  const labels = $$("[data-rail] button").map((b) => b.getAttribute("aria-label") ?? "");
  const at = (start: string) => labels.findIndex((l) => l.startsWith(start));
  assert.ok(at("Grid") >= 0 && at("Grid") < at("Memory") && at("Memory") < at("Usage") && at("Usage") < at("Settings"));
});

test("Escape closes an open rail PickerPopover before an underlying Modal layer", async () => {
  const { registerDismissLayer } = await import("../src/components/ui/dismissStack");
  let modalClosed = 0;
  const unregisterModal = registerDismissLayer({
    id: "test-underlying-modal",
    onDismiss: () => {
      modalClosed += 1;
    },
    contains: () => false,
    dismissOnEscape: true,
    dismissOnOutsideClick: false,
  });
  try {
    await fire(railIcon("Start Claude Code"), "contextmenu");
    assert.ok(menu(), "rail menu should open above modal");
    await act(async () => {
      window.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    assert.equal(menu(), null, "Escape should close the topmost PickerPopover first");
    assert.equal(modalClosed, 0, "underlying Modal should remain open");
  } finally {
    unregisterModal();
  }
});

test("quiet chats keep a model and a second line; hover actions have no competing row tooltip", () => {
  const row = $$("nav .tc-nl-row").find((x) => x.querySelector(".tc-nl-name")?.textContent === "Quiet one")!;
  assert.ok(row.hasAttribute("data-two"));
  assert.match(row.querySelector(".tc-nl-model")?.textContent ?? "", /Claude/);
  assert.equal(row.title, "");
  assert.ok(row.getAttribute("aria-description"));
  assert.ok(row.parentElement?.querySelector(".tc-nl-acts button[aria-label]"));
});

test("the measured strip promotes places, removes More when full, and folds them back on resize", async () => {
  const strip = document.querySelector<HTMLElement>("nav .tc-nl-tools")!;
  const measure = strip.querySelector<HTMLElement>(".tc-nl-tools-measure")!;
  const widths = [48, 88, 64, 60, 56, 60, 100, 48];
  [...measure.children].forEach((el, i) => {
    el.getBoundingClientRect = () => ({ width: widths[i] }) as DOMRect;
  });
  const resize = async (width: number) => {
    Object.defineProperty(strip, "clientWidth", { configurable: true, value: width + 12 });
    await act(async () => { for (const callback of resizeCallbacks) callback(); });
  };
  const labels = () => [...strip.querySelectorAll(".tc-nl-tool")].map((b) => b.lastElementChild?.textContent);
  await resize(340);
  assert.deepEqual(labels(), ["Files", "Changes", "Artifacts", "Memory", "More"]);
  await fire(strip.querySelector<HTMLElement>(".tc-nl-tool[aria-haspopup]")!, "click");
  assert.deepEqual([...menu()!.querySelectorAll("[role=menuitem]")].map((x) => x.textContent), ["History", "Actions", "Folder settings"]);
  await resize(650);
  assert.equal(menu(), null);
  assert.deepEqual(labels(), ["Files", "Changes", "Artifacts", "Memory", "History", "Actions", "Folder settings"]);
  await resize(200);
  assert.deepEqual(labels(), ["Files", "Changes", "More"]);
  await fire(strip.querySelector<HTMLElement>(".tc-nl-tool[aria-haspopup]")!, "click");
  assert.deepEqual([...menu()!.querySelectorAll("[role=menuitem]")].map((x) => x.textContent), ["Artifacts", "Memory", "History", "Actions", "Folder settings"]);
  await escape();
});

test("one click on an open Terminal lists instances before New terminal", async () => {
  await fire(railIcon("Add Terminal"), "click");
  assert.deepEqual(rows(menu()!), ["Terminal 1", "Terminal 2"]);
  assert.match(menu()!.textContent ?? "", /New terminal/i);
  await escape();
});

test("open top icons highlight without an edge dot while running dock icons keep one and suppress their tooltip", async () => {
  const { useChatDockStore } = await import("../src/stores/chatDockStore");
  const listShown = useChatDockStore.getState().listShown;
  await act(async () => { useChatDockStore.setState({ listShown: true }); });
  const nav = railIcon("Chats, folders and files");
  assert.equal(nav.hasAttribute("data-lit"), true);
  assert.equal(nav.querySelector(".tc-rail-open, .tc-rail-waiting"), null);
  await act(async () => { useChatDockStore.setState({ listShown }); });
  const agent = railIcon("Start Claude Code");
  assert.equal(agent.querySelectorAll(".tc-rail-open, .tc-rail-waiting").length, 1);
  await fire(agent, "click");
  assert.equal(agent.title, "");
  await escape();
});

test("one click on an open Browser lists pages before New browser", async () => {
  const { useBrowserCardStore } = await import("../src/stores/browserCardStore");
  await act(async () => {
    useBrowserCardStore.setState({ cards: { web: { id: "web", url: "https://example.com", title: "Project preview", x: 0, y: 0, w: 800, h: 600, identityId: "default" } } });
  });
  await fire(railIcon("Add Browser"), "click");
  assert.deepEqual(rows(menu()!), ["Project preview"]);
  assert.match(menu()!.textContent ?? "", /New browser/i);
  await escape();
  await act(async () => { useBrowserCardStore.setState({ cards: {} }); });
});

test("a completed chat shows its Done pill and latest snippet beside the model", async () => {
  const { useTerminalRuntimeStore } = await import("../src/terminal/terminalRuntimeStore");
  const { useManagerChatStore } = await import("../src/stores/managerChatStore");
  const { EMPTY_TRANSCRIPT } = await import("../shared/chat-transcript");
  const previousRuntime = useTerminalRuntimeStore.getState().terminals;
  const previousChats = useManagerChatStore.getState().transcripts;
  await act(async () => {
    useTerminalRuntimeStore.setState({ terminals: { ...previousRuntime, c2: { telemetry: { pty_alive: true, turn_state: "turn_complete", derived_status: "done" } } } } as never);
    useManagerChatStore.setState({ transcripts: { ...previousChats, c2: { ...EMPTY_TRANSCRIPT, messages: [{ role: "assistant", parts: [{ type: "text", text: "All files imported" }], at: new Date().toISOString() }], settings: {}, model: "claude-sonnet-4-5", capabilities: null } } } as never);
  });
  const row = $$("nav .tc-nl-row").find((x) => x.querySelector(".tc-nl-name")?.textContent === "Quiet one")!;
  assert.ok(row.hasAttribute("data-two"));
  assert.equal(row.querySelector(".tc-nl-done")?.textContent, "Done");
  assert.match(row.querySelector(".tc-nl-line")?.textContent ?? "", /All files imported/);
  await act(async () => {
    useTerminalRuntimeStore.setState({ terminals: previousRuntime });
    useManagerChatStore.setState({ transcripts: previousChats });
  });
});

test("a non-git folder omits Changes and History from both the strip and More", async () => {
  const { useProjectStore } = await import("../src/stores/projectStore");
  const prev = useProjectStore.getState().projects;
  await act(async () => {
    useProjectStore.setState({
      projects: [
        ...prev,
        { id: "p-notes", name: "notes", path: "/w/notes", worktrees: [{ id: "wn", name: "notes", path: "/w/notes", isPrimary: true, terminals: [] }] },
      ],
    } as never);
  });
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
  try {
    const section = document.querySelector<HTMLElement>('nav section[aria-label="notes"]')!;
    const toggle = section.querySelector<HTMLElement>("button[aria-expanded]")!;
    if (toggle.getAttribute("aria-expanded") !== "true") await fire(toggle, "click");
    const stripLabels = [...section.querySelectorAll(".tc-nl-tool")].map((b) => b.lastElementChild?.textContent);
    assert.deepEqual(stripLabels, ["Files", "Artifacts", "Memory", "More"]);
    await fire(section.querySelector<HTMLElement>(".tc-nl-tool[aria-haspopup]")!, "click");
    assert.deepEqual([...menu()!.querySelectorAll("[role=menuitem]")].map((x) => x.textContent), ["Actions", "Folder settings"]);
    await escape();
  } finally {
    await act(async () => { useProjectStore.setState({ projects: prev } as never); });
  }
});
