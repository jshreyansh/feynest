import test from "node:test";
import assert from "node:assert/strict";
import { effectiveLevel, type BrowserApproval, type BrowserAsk } from "../shared/browser-permission";
import { waitingItems, waitingTotal } from "../src/attention/waitingCount";

function installBrowserGlobals() {
  const storage = new Map<string, string>();
  const navigator = { language: "en-US", userAgent: "node-test" };
  const localStorage = {
    getItem(key: string) {
      return storage.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      storage.set(key, value);
    },
    removeItem(key: string) {
      storage.delete(key);
    },
    clear() {
      storage.clear();
    },
  };

  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: localStorage,
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: navigator,
  });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      innerHeight: 900,
      innerWidth: 1440,
      localStorage,
      navigator,
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
      feynest: undefined,
    },
  });
}

/** The stores are module singletons; every test starts from a known registry. */
async function fresh(ids: string[]) {
  installBrowserGlobals();
  const registry = await import("../src/stores/canvasRegistryStore.ts");
  const scene = registry.useCanvasRegistryStore.getState().canvases[0].scene;
  registry.useCanvasRegistryStore.getState().hydrate(
    ids.map((id, index) => ({ id, name: `Canvas ${index + 1}`, createdAt: index + 1, scene })),
    ids[0],
  );
  const { useBrowserCardStore } = await import("../src/stores/browserCardStore.ts");
  useBrowserCardStore.setState({ cards: {} });
  const levels = await import("../src/browser/browserLevels.ts");
  const approvals = await import("../src/browser/browserApprovals.ts");
  approvals.useTaskApprovalStore.setState({ list: [] });
  return { ...registry, useBrowserCardStore, ...levels, ...approvals };
}

const ask = (id: string, at: number, cardId = "browser-1"): BrowserAsk => ({
  id,
  cardId,
  actor: "terminal:t1",
  level: "big",
  kind: "send",
  what: 'Click "Send"',
  url: "https://mail.google.com/mail/u/0/",
  at,
  answers: ["once", "task", "site", "deny"],
});

test("with nothing set, main hears no level and acts at Ask for big steps", async () => {
  const s = await fresh(["here"]);
  const id = s.useBrowserCardStore.getState().addCard("https://example.com", "identity-default");
  const levels = s.browserAgentLevels(id, "terminal:t1");
  assert.deepEqual(levels, { workdesk: null, agent: null, tile: null, approvals: [], siteRules: {} });
  assert.equal(effectiveLevel(levels), "big");
});

test("the workdesk's, an agent's and a tile's levels reach main; the more careful of agent and tile wins", async () => {
  const s = await fresh(["here", "other"]);
  const id = s.useBrowserCardStore.getState().addCard("https://example.com", "identity-default");
  s.setWorkdeskBrowserLevel("full");
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t1"), { workdesk: "full", agent: null, tile: null, approvals: [], siteRules: {} });
  s.setAgentBrowserLevel("t1", "look");
  s.setTileBrowserLevel(id, "full");
  const levels = s.browserAgentLevels(id, "terminal:t1");
  assert.deepEqual(levels, { workdesk: "full", agent: "look", tile: "full", approvals: [], siteRules: {} });
  // A tile made Full access doesn't free an agent kept to Look only.
  assert.equal(effectiveLevel(levels), "look");
  // Another agent only has the tile's.
  assert.equal(effectiveLevel(s.browserAgentLevels(id, "terminal:t2")), "full");
  // The agent's own level is the open workdesk's, not every workdesk's.
  const other = s.useCanvasRegistryStore.getState().canvases.find((c) => c.id === "other");
  assert.equal(other?.browserAgentLevels, undefined);
});

test("going back to the default removes the setting rather than saving a blank", async () => {
  const s = await fresh(["here"]);
  const id = s.useBrowserCardStore.getState().addCard("https://example.com", "identity-default");
  s.setWorkdeskBrowserLevel("look");
  s.setAgentBrowserLevel("t1", "every");
  s.setTileBrowserLevel(id, "every");
  s.setWorkdeskBrowserLevel(null);
  s.setAgentBrowserLevel("t1", null);
  s.setTileBrowserLevel(id, null);
  const canvas = s.useCanvasRegistryStore.getState().canvases[0];
  assert.equal("browserAgentLevel" in canvas, false);
  assert.equal("browserAgentLevels" in canvas, false);
  assert.equal("agentLevel" in s.useBrowserCardStore.getState().cards[id], false);
});

test("a closed agent's own level goes with it", async () => {
  const s = await fresh(["here", "other"]);
  s.setAgentBrowserLevel("t1", "look");
  s.setAgentBrowserLevel("t2", "full");
  s.forgetAgentBrowserLevel("t1");
  assert.deepEqual(s.useCanvasRegistryStore.getState().canvases[0].browserAgentLevels, { t2: "full" });
});

test("a level that isn't one is never read as a freer one", async () => {
  const s = await fresh(["here"]);
  const id = s.useBrowserCardStore.getState().addCard("https://example.com", "identity-default");
  s.useBrowserCardStore.getState().updateCard(id, { agentLevel: "everything" as never });
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t1"), { workdesk: null, agent: null, tile: null, approvals: [], siteRules: {} });
  assert.deepEqual(s.browserAgentLevels("browser-gone", "user"), { workdesk: null, agent: null, tile: null, approvals: [], siteRules: {} });
});

test("a saved workdesk keeps its levels; anything else in their place is dropped", async () => {
  installBrowserGlobals();
  const { readWorkspaceSnapshot } = await import("../src/snapshotBridge.ts?browser-levels");
  const scene = { version: 2, camera: { x: 0, y: 0, zoom: 1 }, projects: [], annotations: [], browserCards: {} };
  const restored = readWorkspaceSnapshot({
    version: 3,
    activeCanvasId: "a",
    canvases: [
      { id: "a", name: "A", createdAt: 1, scene, browserAgentLevel: "look", browserAgentLevels: { t1: "full", t2: "anything", t3: 4 } },
      { id: "b", name: "B", createdAt: 2, scene, browserAgentLevel: "yolo", browserAgentLevels: { t2: "nope" } },
    ],
    identities: [],
    activeIdentityId: "",
  });
  const [a, b] = restored!.workspace.canvases;
  assert.equal(a.browserAgentLevel, "look");
  assert.deepEqual(a.browserAgentLevels, { t1: "full" });
  assert.equal("browserAgentLevel" in b, false);
  assert.equal("browserAgentLevels" in b, false);
});

test("each browser ask is a card in Needs you on the open workdesk, oldest first", () => {
  const items = waitingItems({ workdesks: ["here", "other"], active: "here", tasks: [], requests: [], agents: [], browserAsks: [ask("ask-2", 20), ask("ask-1", 10, "browser-2")] });
  const here = items.get("here") ?? [];
  assert.deepEqual(here.map((x) => (x.kind === "browser" ? x.ask.id : x.kind)), ["ask-1", "ask-2"]);
  assert.equal(items.has("other"), false);
  assert.equal(waitingTotal(items), 2);
});

test("__tcApi's setBrowserAgentLevel sets and clears each scope, and refuses what isn't a level or a tile", async () => {
  const s = await fresh(["here"]);
  const id = s.useBrowserCardStore.getState().addCard("https://example.com", "identity-default");
  assert.equal(s.setBrowserAgentLevel("workdesk", "every"), true);
  assert.equal(s.setBrowserAgentLevel("agent", "look", "terminal:t1"), true);
  assert.equal(s.setBrowserAgentLevel("tile", "full", id), true);
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t1"), { workdesk: "every", agent: "look", tile: "full", approvals: [], siteRules: {} });
  assert.equal(s.setBrowserAgentLevel("tile", "full", "browser-gone"), false);
  assert.equal(s.setBrowserAgentLevel("agent", "look"), false);
  assert.equal(s.setBrowserAgentLevel("workdesk", "yolo" as never), false);
  s.setBrowserAgentLevel("agent", null, "t1");
  s.setBrowserAgentLevel("tile", null, id);
  s.setBrowserAgentLevel("workdesk", null);
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t1"), { workdesk: null, agent: null, tile: null, approvals: [], siteRules: {} });
});

// Standing approvals (src/browser/browserApprovals.ts): kept here, read by main.

const approval = (over: Partial<BrowserApproval> = {}): BrowserApproval => ({
  id: "appr-1",
  scope: "site",
  actor: "terminal:t1",
  host: "mail.google.com",
  kind: "send",
  what: 'Click "Send"',
  at: 1,
  ...over,
});

test("a site approval is saved with the open workdesk and reaches main for every agent; a task one only for its agent", async () => {
  const s = await fresh(["here", "other"]);
  const id = s.useBrowserCardStore.getState().addCard("https://mail.google.com/", "identity-default");
  assert.equal(s.keepBrowserApproval(approval()), true);
  assert.equal(s.keepBrowserApproval(approval({ id: "appr-2", scope: "task", kind: "delete", until: Date.now() + 60_000 })), true);
  const canvases = s.useCanvasRegistryStore.getState().canvases;
  assert.deepEqual(canvases[0].browserSiteApprovals?.map((a) => a.id), ["appr-1"]);
  assert.equal(canvases[1].browserSiteApprovals, undefined, "only the open workdesk");
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t1").approvals?.map((a) => a.id), ["appr-1", "appr-2"]);
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t2").approvals?.map((a) => a.id), ["appr-1"]);
});

test("the same site and kind again replaces the old approval rather than adding one", async () => {
  const s = await fresh(["here"]);
  s.keepBrowserApproval(approval());
  s.keepBrowserApproval(approval({ id: "appr-9", what: 'Click "Send now"' }));
  assert.deepEqual(s.useCanvasRegistryStore.getState().canvases[0].browserSiteApprovals?.map((a) => a.id), ["appr-9"]);
});

test("Remove takes an approval back; a closed agent's task approvals go with it; an ended one isn't read", async () => {
  const s = await fresh(["here"]);
  const id = s.useBrowserCardStore.getState().addCard("https://mail.google.com/", "identity-default");
  s.keepBrowserApproval(approval());
  s.keepBrowserApproval(approval({ id: "appr-2", scope: "task", until: Date.now() + 60_000 }));
  s.keepBrowserApproval(approval({ id: "appr-3", scope: "task", kind: "post", until: Date.now() - 1 }));
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t1").approvals?.map((a) => a.id), ["appr-1", "appr-2"]);
  s.removeBrowserApproval("appr-1");
  assert.equal("browserSiteApprovals" in s.useCanvasRegistryStore.getState().canvases[0], false);
  s.forgetAgentApprovals("t1");
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t1").approvals, []);
});

test("what isn't an approval is never kept: paying, passwords, a made-up scope or host", async () => {
  const s = await fresh(["here"]);
  assert.equal(s.keepBrowserApproval(approval({ kind: "pay" })), false);
  assert.equal(s.keepBrowserApproval(approval({ kind: "security" })), false);
  assert.equal(s.keepBrowserApproval({ ...approval(), scope: "everywhere" }), false);
  assert.equal(s.keepBrowserApproval(approval({ host: "mail.google.com/evil" })), false);
  assert.equal(s.keepBrowserApproval(approval({ scope: "task" })), false, "a task approval has an end");
  assert.equal(s.keepBrowserApproval("send"), false);
  assert.equal("browserSiteApprovals" in s.useCanvasRegistryStore.getState().canvases[0], false);
});

test("a saved workdesk keeps its site approvals; paying or a broken one is dropped", async () => {
  installBrowserGlobals();
  const { readWorkspaceSnapshot } = await import("../src/snapshotBridge.ts?browser-approvals");
  const scene = { version: 2, camera: { x: 0, y: 0, zoom: 1 }, projects: [], annotations: [], browserCards: {} };
  const restored = readWorkspaceSnapshot({
    version: 3,
    activeCanvasId: "a",
    canvases: [{ id: "a", name: "A", createdAt: 1, scene, browserSiteApprovals: [approval(), approval({ id: "x", kind: "pay" }), { id: "y" }, approval({ id: "z", scope: "task", until: 5 })] }],
    identities: [],
    activeIdentityId: "",
  });
  assert.deepEqual(restored!.workspace.canvases[0].browserSiteApprovals?.map((a) => a.id), ["appr-1"]);
});

// Site rules (src/browser/browserLevels.ts setSiteRule): saved with the workdesk, read by main.

test("a site rule is saved with the open workdesk and reaches main; as the workdesk takes it away", async () => {
  const s = await fresh(["here", "other"]);
  const id = s.useBrowserCardStore.getState().addCard("https://docs.google.com/", "identity-default");
  assert.equal(s.setSiteRule("docs.google.com", "full", ["share", "pay" as never]), true);
  assert.deepEqual(s.browserAgentLevels(id, "terminal:t1").siteRules, { "docs.google.com": { level: "full", allow: ["share"] } });
  assert.equal(s.levelOn(id, "t1"), "full");
  assert.equal(s.useCanvasRegistryStore.getState().canvases[1].browserSiteRules, undefined, "only the open workdesk");
  // Changing the level keeps what it doesn't ask about.
  s.setSiteRule("docs.google.com", "big");
  assert.deepEqual(s.useCanvasRegistryStore.getState().canvases[0].browserSiteRules, { "docs.google.com": { level: "big", allow: ["share"] } });
  s.setSiteRule("docs.google.com", null, []);
  assert.equal("browserSiteRules" in s.useCanvasRegistryStore.getState().canvases[0], false);
  assert.equal(s.setSiteRule("docs.google.com/x", "full"), false);
  assert.equal(s.setSiteRule("docs.google.com", "yolo" as never), false);
});

test("a bank tile shows Look only until the person sets a level for the site", async () => {
  const s = await fresh(["here"]);
  const id = s.useBrowserCardStore.getState().addCard("https://www.paypal.com/myaccount", "identity-default");
  s.setWorkdeskBrowserLevel("full");
  assert.equal(s.levelOn(id, "t1"), "look");
  s.setSiteRule("www.paypal.com", "big");
  assert.equal(s.levelOn(id, "t1"), "big");
});

test("a saved workdesk keeps its site rules; a broken host or rule is dropped", async () => {
  installBrowserGlobals();
  const { readWorkspaceSnapshot } = await import("../src/snapshotBridge.ts?browser-site-rules");
  const scene = { version: 2, camera: { x: 0, y: 0, zoom: 1 }, projects: [], annotations: [], browserCards: {} };
  const restored = readWorkspaceSnapshot({
    version: 3,
    activeCanvasId: "a",
    canvases: [{ id: "a", name: "A", createdAt: 1, scene, browserSiteRules: { "docs.google.com": { level: "full", allow: ["share", "pay"] }, "bad host/x": { level: "full" }, "mail.google.com": { level: "yolo" } } }],
    identities: [],
    activeIdentityId: "",
  });
  assert.deepEqual(restored!.workspace.canvases[0].browserSiteRules, { "docs.google.com": { level: "full", allow: ["share"] } });
});

test("a tile's level is still there after its page is put to sleep and woken, and its workdesk saved and restored", async () => {
  const s = await fresh(["here"]);
  const { useBrowserDiscardStore } = await import("../src/stores/browserDiscardStore.ts");
  const { useSurfaceLeaseStore, browserSurfaceId } = await import("../src/surfaces/surfaceLeaseStore.ts");
  const { captureLiveCanvasScene, applyCanvasSceneToLive } = await import("../src/canvas/canvasSceneIO.ts");
  const id = s.useBrowserCardStore.getState().addCard("https://example.com", "identity-default");
  s.setTileBrowserLevel(id, "full");
  const level = () => effectiveLevel(s.browserAgentLevels(id, "terminal:t1"));
  assert.equal(level(), "full");
  const lease = useSurfaceLeaseStore.getState();
  lease.setLivingPaperEnabled(true);
  const unregister = lease.registerSurface({ surfaceId: browserSurfaceId(id), kind: "browser", workdeskId: "here", initialState: "live" });
  assert.equal(lease.freezeSurface(browserSurfaceId(id)), true);
  assert.equal(level(), "full", "frozen");
  assert.equal(lease.demoteToPaper(browserSurfaceId(id)), true);
  assert.equal(level(), "full", "on paper");
  useBrowserDiscardStore.getState().discard(id, null);
  assert.equal(level(), "full", "its page unloaded");
  useBrowserDiscardStore.getState().wake(id, Date.now(), { force: true });
  assert.equal(level(), "full", "awake again");
  unregister();
  const saved = JSON.parse(JSON.stringify(captureLiveCanvasScene()));
  s.useBrowserCardStore.setState({ cards: {} });
  assert.equal(level(), "big", "a tile that isn't there is never read as freer");
  applyCanvasSceneToLive(saved);
  assert.equal(level(), "full");
});
