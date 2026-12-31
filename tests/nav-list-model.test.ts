import test from "node:test";
import assert from "node:assert/strict";
import { folderPlaceCount, commandName, foldedMarks, foldKey, isListOpen, loadFolds, numberNames, orderChats, saveFolds, shortCount, type RowMark } from "../src/toolbar/navListModel";
import { openByIcon, openNotPinned, type OpenTerminal } from "../src/toolbar/railModel";

test("chats and terminals start open, worktrees and archived start folded, and a change sticks to its own folder", () => {
  assert.deepEqual((["chats", "terminals", "worktrees", "archived"] as const).map((l) => isListOpen({}, "a", l)), [true, true, false, false]);
  const folds = { [foldKey("a", "chats")]: false, [foldKey("a", "worktrees")]: true };
  assert.equal(isListOpen(folds, "a", "chats"), false);
  assert.equal(isListOpen(folds, "a", "worktrees"), true);
  assert.equal(isListOpen(folds, "b", "chats"), true);
});

test("folds are kept for each workdesk, and a damaged value costs nothing else", () => {
  const kept = new Map<string, string>();
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) },
  });
  try {
    saveFolds("one", { "chats:a": false });
    assert.deepEqual(loadFolds("one"), { "chats:a": false });
    assert.deepEqual(loadFolds("two"), {});
    kept.set([...kept.keys()][0], '{"chats:a":"no","terminals:a":true}');
    assert.deepEqual(loadFolds("one"), { "terminals:a": true });
    kept.set([...kept.keys()][0], "not json");
    assert.deepEqual(loadFolds("one"), {});
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});

test("chats read: needs you, starred, running, new, the rest; each group in the order it came", () => {
  const chat = (id: string, mark: RowMark | null, starred = false) => ({ id, mark, starred });
  const items = [
    chat("read-1", null),
    chat("star-run", "run", true),
    chat("new", "unread"),
    chat("run", "run"),
    chat("star-read", null, true),
    chat("need", "need"),
    chat("star-need", "need", true),
    chat("read-2", null),
  ];
  assert.deepEqual(orderChats(items, (i) => i.mark).map((i) => i.id), ["need", "star-need", "star-run", "star-read", "run", "new", "read-1", "read-2"]);
});

test("a folded list shows each kind of mark once, most pressing first", () => {
  assert.deepEqual(foldedMarks(["unread", null, "run", "need", "run"]), ["need", "run", "unread"]);
  assert.deepEqual(foldedMarks([null, null]), []);
});

test("counts stay short, and are never rounded up", () => {
  assert.deepEqual([0, 950, 1000, 1270, 9990, 14_300, 999_999, 2_140_000].map(shortCount), ["0", "950", "1k", "1.2k", "9.9k", "14k", "999k", "2.1m"]);
  assert.equal(shortCount(Number.NaN), "0");
});

test("what a terminal runs is said the way you'd say it", () => {
  const said: Array<[string | null | undefined, string]> = [
    ["node /w/app/node_modules/.bin/vite --port 3000", "vite"],
    ["node /opt/homebrew/lib/node_modules/pnpm/bin/pnpm.cjs dev", "pnpm dev"],
    ["npm run build", "npm run build"],
    ["python3 -m http.server 8000", "http.server"],
    ["/usr/bin/vim notes.md", "vim"],
    ["", ""],
    [undefined, ""],
    [null, ""],
  ];
  for (const [line, name] of said) assert.equal(commandName(line), name, String(line));
  assert.ok(commandName(`/bin/${"x".repeat(60)}`).length <= 22);
});

test("terminals that share a name are numbered; one with its own name keeps it", () => {
  assert.deepEqual(numberNames(["Terminal", "Logs", "Terminal"]), ["Terminal 1", "Logs", "Terminal 2"]);
  assert.deepEqual(numberNames(["Terminal"]), ["Terminal"]);
});

const term = (id: string, type: string, more: Partial<OpenTerminal> = {}): OpenTerminal => ({ id, type, ...more });

test("an icon lists what's open of it: never the manager, nor what's put away", () => {
  const open = openByIcon(
    [
      term("m", "claude"),
      term("c1", "claude"),
      term("c2", "claude", { profileId: "work" }),
      term("c3", "claude", { minimized: true }),
      term("c4", "claude", { stashed: true }),
      term("s", "shell"),
      term("k", "custom", { customAgentId: "kimi" }),
    ],
    "m",
  );
  assert.deepEqual(Object.fromEntries(open), { claude: ["c1", "c2"], "profile:work": ["c2"], shell: ["s"], "custom:kimi": ["k"] });
});

test("something open without a pinned icon still shows, once, and goes when it closes", () => {
  const open = openByIcon([term("c", "claude"), term("x", "codex"), term("s", "shell")], null);
  assert.deepEqual(openNotPinned(open, ["claude", "note"], 0), ["codex", "shell"]);
  assert.deepEqual(openNotPinned(open, ["claude", "codex", "shell"], 1), ["browser"]);
  assert.deepEqual(openNotPinned(open, ["claude", "codex", "shell", "browser"], 1), []);
  assert.deepEqual(openNotPinned(new Map(), ["claude"], 0), []);
  // One started from a pinned profile is reached there already.
  const profile = openByIcon([term("p", "claude", { profileId: "work" })], null);
  assert.deepEqual(openNotPinned(profile, ["profile:work"], 0), []);
});

test("folder places promote in priority order, reserve More, and reclaim it when all fit", () => {
  const widths = [48, 88, 64, 60, 56, 60, 100];
  assert.equal(folderPlaceCount(200, widths, 48), 2);
  assert.equal(folderPlaceCount(260, widths, 48), 3);
  assert.equal(folderPlaceCount(340, widths, 48), 4);
  const full = widths.reduce((a, b) => a + b, 0) + 6 * 4;
  assert.equal(folderPlaceCount(full, widths, 48), 7);
  assert.ok(folderPlaceCount(full - 1, widths, 48) < 7);
  assert.equal(folderPlaceCount(260, widths, 48), 3, "shrinking folds promoted tools back");
  let previous = 2;
  for (let width = 180; width < 700; width++) {
    const count = folderPlaceCount(width, widths, 48);
    assert.ok(count >= previous, "widening cannot demote a place");
    previous = count;
  }
  assert.equal(folderPlaceCount(400, [], 48), 0);
  assert.equal(folderPlaceCount(260, widths.map((w) => w * 1.3), 80), 2, "long translations reserve their real widths");
});
