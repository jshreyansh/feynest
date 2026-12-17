import test from "node:test";
import assert from "node:assert/strict";
import { overviewInventory, groupOverview, queryOverview, navigationWidths, TAB_MIN_WIDTH, type OverviewCard } from "../src/workdesk/overviewModel";
import { buildWorkdeskSections } from "../src/workdesk/workdeskModel";
import { fitToPanel, loadNavigation, useWorkdeskViewStore } from "../src/stores/workdeskViewStore";

const cards: OverviewCard[] = [
  { kind: "terminal", id: "a", title: "Claude", label: "Fix auth", subtitle: "api branch", type: "claude", state: "active", isAgent: true } as OverviewCard,
  { kind: "terminal", id: "b", title: "Codex", label: "Review", subtitle: "main", type: "codex", state: "attention", isAgent: true } as OverviewCard,
  { kind: "browser", id: "b1", title: "Docs", host: "example.org", url: "https://example.org/auth", identityId: "personal" },
  { kind: "note", id: "n", title: "Checklist", body: "OAuth deployment steps" },
  { kind: "task", id: "t", title: "Ship auth", n: 2, column: "working", progress: "1/2", percent: 50, note: "Ask owner" },
  { kind: "file", id: "f", title: "auth.md", path: "/repo/docs/auth.md" },
];

test("search matches present names, agent types, URLs, note bodies, task numbers and file paths", () => {
  const search = (q: string) => queryOverview(cards, q, "all", "all", "attention").visible.map(c => c.id);
  assert.deepEqual(search("claude api"), ["a"]);
  assert.deepEqual(search("example.org/auth"), ["b1"]);
  assert.deepEqual(search("oauth"), ["n"]);
  assert.deepEqual(search("T-2 owner"), ["t"]);
  assert.deepEqual(search("/repo/docs"), ["f"]);
  assert.deepEqual(search("no match"), []);
});

test("type counts include files; query/state facets agree with visible items", () => {
  const result = queryOverview(cards, "auth", "files", "all", "name");
  assert.deepEqual(result.visible.map(c => c.id), ["f"]);
  assert.equal(result.counts.all, 5);
  assert.equal(result.counts.files, 1);
  assert.equal(result.counts.agents, 1);
  const running = queryOverview(cards, "", "all", "running", "attention");
  assert.deepEqual(running.visible.map(c => c.id), ["a", "t"]);
  assert.equal(running.counts.files, 0);
  assert.deepEqual(queryOverview(cards, "", "agents", "attention", "name").visible.map(c => c.id), ["b"]);
});

test("sorts are stable and never mutate tab/source order", () => {
  const original = cards.map(c => c.id);
  assert.deepEqual(queryOverview(cards, "", "all", "all", "attention").visible.map(c => c.id), ["b", "a", "t", "b1", "n", "f"]);
  assert.equal(queryOverview(cards, "", "all", "all", "name").visible[0].id, "f");
  assert.deepEqual(cards.map(c => c.id), original);
});

test("inventory counts canvas files once, separately from model counts", () => {
  const sections = buildWorkdeskSections({ projects: [], telemetry: new Map(), browsers: [], identityNames: {}, tasks: [], notes: [], managerTerminalId: null });
  const inventory = overviewInventory(sections, [{ id: "f", path: "/tmp/test.md" } as any]);
  assert.equal(queryOverview(inventory, "", "all", "all", "attention").counts.all, 1);
  assert.equal(queryOverview(inventory, "", "files", "all", "attention").counts.files, 1);
  assert.equal(sections.counts.all, 0);
});

test("hover allocation stays at rail width; pinned layout preserves usable narrow content", () => {
  assert.deepEqual(navigationWidths(1000, false), { expanded: 220, allocated: 44 });
  assert.deepEqual(navigationWidths(1000, true), { expanded: 220, allocated: 220 });
  for (const pane of [120, 240, 400, 539]) {
    const widths = navigationWidths(pane, true);
    assert.equal(widths.allocated, 44);
    assert.ok(widths.expanded <= pane - 16);
  }
  assert.equal(TAB_MIN_WIDTH, 96);
});

test("orientation and pin preference persist without changing selected content, projection or tab order", () => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) } });
  const initial = useWorkdeskViewStore.getState();
  initial.openFile("/repo/a.md");
  initial.openFile("/repo/b.md");
  const selected = useWorkdeskViewStore.getState().openNode;
  const files = useWorkdeskViewStore.getState().fileTabs;
  const projection = { cardId: "browser", rect: { x: 10, y: 20, w: 400, h: 600 } };
  initial.setProjection(projection.cardId, projection);
  initial.setNavigation("vertical", true);
  assert.deepEqual(loadNavigation(), { tabOrientation: "vertical", tabsPinned: true });
  initial.setNavigation("horizontal");
  assert.equal(useWorkdeskViewStore.getState().openNode, selected);
  assert.equal(useWorkdeskViewStore.getState().fileTabs, files);
  assert.equal(useWorkdeskViewStore.getState().projections[projection.cardId], projection);
  storage.set("feynest.workdeskView.navigation.v1", '{"tabOrientation":"bad","tabsPinned":"true"}');
  assert.deepEqual(loadNavigation(), { tabOrientation: "horizontal", tabsPinned: false });
  storage.set("feynest.workdeskView.navigation.v1", "bad json");
  assert.deepEqual(loadNavigation(), { tabOrientation: "horizontal", tabsPinned: false });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem() { throw Error("denied"); }, setItem() { throw Error("denied"); } } });
  initial.setNavigation("vertical", false);
  assert.equal(useWorkdeskViewStore.getState().tabOrientation, "vertical");
  assert.deepEqual(loadNavigation(), { tabOrientation: "horizontal", tabsPinned: false });
  useWorkdeskViewStore.setState(initial);
  Reflect.deleteProperty(globalThis, "localStorage");
});


test("group order reflects the chosen sort and keeps browser identities separate", () => {
  const sorted = queryOverview(cards, "", "all", "all", "type").visible;
  assert.deepEqual(groupOverview(sorted).map(g => g.type), ["agents", "browsers", "files", "notes", "tasks"]);
  const needsTask = { ...cards[4], column: "needs" } as OverviewCard;
  const onlyRunningAgent = [cards[0], needsTask];
  assert.deepEqual(groupOverview(queryOverview(onlyRunningAgent, "", "all", "all", "attention").visible).map(g => g.type), ["tasks", "agents"]);
  const browser = cards[2];
  const grouped = groupOverview([browser, { ...browser, id: "b2", identityId: "work" } as OverviewCard]);
  assert.deepEqual(grouped.map(g => g.identityId), ["personal", "work"]);
});

test("activity excerpts remove markdown presentation without losing useful text", async () => {
  const { overviewPlainText } = await import("../src/workdesk/overviewModel");
  assert.equal(overviewPlainText("## Result\n- **Fixed** [the login](https://example.org)\n> `pnpm test` passed"), "Result Fixed the login pnpm test passed");
  assert.equal(overviewPlainText("```ts\nconst file_name = 'a_b';\n```"), "const file_name = 'a_b';");
  assert.equal(overviewPlainText("*Working* on __auth__ ~~old~~"), "Working on auth old");
  assert.equal(overviewPlainText("\n \t"), "");
});

test("a browser laid under a grid tab takes the panel's curve in the corners it sits in, and no border along the panel's edges", () => {
  const inner = { left: 0, top: 0, right: 1000, bottom: 800 };
  // Tabs down the left: the page fills the rest, flush top, right and bottom.
  const side = fitToPanel({ left: 48, top: 0, right: 1000, bottom: 800 }, inner, 25);
  assert.deepEqual(side.radii, [0, 25, 25, 0]);
  assert.deepEqual(side.edges, { top: true, right: true, bottom: true, left: false });
  // Tabs across the top: flush left, right and bottom.
  const top = fitToPanel({ left: 0, top: 48, right: 1000, bottom: 800 }, inner, 25);
  assert.deepEqual(top.radii, [0, 0, 25, 25]);
  // Sub-pixel layout still counts as flush; a real gap doesn't.
  assert.deepEqual(fitToPanel({ left: 0.6, top: 0.4, right: 999.5, bottom: 790 }, inner, 25).radii, [25, 25, 0, 0]);
});

test("Overview Starred filter narrows to starred tiles and updates counts without mutating source order (T-90)", () => {
  const starredCards: OverviewCard[] = [
    { ...cards[0], starred: true } as OverviewCard,
    cards[1],
    { kind: "terminal", id: "sh", title: "Shell", label: "Dev server", subtitle: "main", type: "shell", state: "idle", isAgent: false, starred: true } as OverviewCard,
    cards[2],
    cards[3],
  ];
  const allRes = queryOverview(starredCards, "", "all", "all", "attention", false);
  assert.equal(allRes.starredCount, 2);
  assert.equal(allRes.visible.length, 5);

  const starredOnly = queryOverview(starredCards, "", "all", "all", "attention", true);
  assert.equal(starredOnly.starredCount, 2);
  assert.deepEqual(starredOnly.visible.map((c) => c.id), ["a", "sh"]);
  assert.equal(starredOnly.counts.all, 2);
  assert.equal(starredOnly.counts.agents, 1);
  assert.equal(starredOnly.counts.terminals, 1);
  assert.equal(starredOnly.counts.browsers, 0);

  // Composing Starred + type facet ("agents") returns only starred agents.
  const starredAgents = queryOverview(starredCards, "", "agents", "all", "attention", true);
  assert.deepEqual(starredAgents.visible.map((c) => c.id), ["a"]);
});
