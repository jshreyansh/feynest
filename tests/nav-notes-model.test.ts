import test from "node:test";
import assert from "node:assert/strict";
import type { BoardElement } from "../src/types/board";
import {
  RECENT_NOTES_LIMIT,
  buildNavNotes,
  detectTouchedNoteIds,
  extractNavNotes,
  formatNoteAge,
  isNoteHandSettled,
  loadPinnedNotes,
  loadSettledNotes,
  loadTouchedNotes,
  normalizePinnedNotes,
  normalizeTimestampMap,
  savePinnedNotes,
  saveSettledNotes,
  saveTouchedNotes,
  settleNote,
  settleNotes,
  togglePinnedNote,
  touchNote,
  unsettleNote,
  unsettleNotes,
} from "../src/toolbar/navNotesModel";

function sticky(id: string, text: string, parent?: string): BoardElement {
  return {
    id,
    type: "sticky",
    text,
    color: "amber",
    x: 0,
    y: 0,
    w: 200,
    h: 160,
    ...(parent ? { parent } : {}),
  };
}

function section(id: string, title: string): BoardElement {
  return {
    id,
    type: "section",
    title,
    color: "ink",
    x: 0,
    y: 0,
    w: 500,
    h: 400,
  };
}

function frame(id: string, title: string): BoardElement {
  return {
    id,
    type: "frame",
    title,
    color: "ink",
    x: 0,
    y: 0,
    w: 500,
    h: 400,
  };
}

test("normalizePinnedNotes keeps deduplicated non-empty strings in order", () => {
  assert.deepEqual(
    normalizePinnedNotes(["k-2", "", "  ", "k-1", "k-2", 99, null]),
    ["k-2", "k-1"],
  );
  assert.deepEqual(normalizePinnedNotes("nope"), []);
});

test("togglePinnedNote appends on pin and removes on unpin", () => {
  assert.deepEqual(togglePinnedNote([], "k-1"), ["k-1"]);
  assert.deepEqual(togglePinnedNote(["k-1"], "k-2"), ["k-1", "k-2"]);
  assert.deepEqual(togglePinnedNote(["k-1", "k-2"], "k-1"), ["k-2"]);
});

test("normalizeTimestampMap keeps only valid positive finite timestamps", () => {
  assert.deepEqual(
    normalizeTimestampMap({ a: 1000, b: -5, c: 0, d: Number.NaN, e: "123", " ": 500 }),
    { a: 1000 },
  );
  assert.deepEqual(normalizeTimestampMap(null), {});
  assert.deepEqual(normalizeTimestampMap([1000]), {});
});

test("pinned notes lift to the top in pin order and are excluded from recent/settled", () => {
  const view = buildNavNotes({
    notes: [
      { id: "n1", title: "One", text: "One" },
      { id: "n2", title: "Two", text: "Two" },
      { id: "n3", title: "Three", text: "Three" },
      { id: "n4", title: "Four", text: "Four" },
    ],
    sections: [],
    pinnedIds: ["n4", "n2", "missing"],
    touchedAt: { n1: 300, n2: 100, n3: 400, n4: 200 },
  });

  assert.equal(view.totalCount, 4);
  assert.deepEqual(
    view.pinned.map((n) => n.id),
    ["n4", "n2"],
  );
  assert.deepEqual(
    view.recent.map((e) => e.id),
    ["n3", "n1"],
  );
  assert.equal(view.settled.length, 0);
  assert.equal(view.settledNoteCount, 0);
});

test("notes sharing a BoardSection parent fold into one stack; titles are never guessed", () => {
  const elements: BoardElement[] = [
    section("sec-q", "Memory questions A–H"),
    frame("frm-1", "Frame not section"),
    sticky("n1", "A. First question", "sec-q"),
    sticky("n2", "B. Second question", "sec-q"),
    sticky("n3", "C. Third question", "sec-q"),
    // Similar titles with no section parent must NOT be guessed into a stack.
    sticky("n4", "Q1: Loose note"),
    sticky("n5", "Q2: Loose note"),
    // Notes inside a frame (not a BoardSection) are not grouped as a section stack.
    sticky("n6", "In frame 1", "frm-1"),
    sticky("n7", "In frame 2", "frm-1"),
  ];
  const { notes, sections } = extractNavNotes(elements, "Empty note");
  const view = buildNavNotes({
    notes,
    sections,
    touchedAt: { n1: 100, n2: 500, n3: 200, n4: 400, n5: 350, n6: 300, n7: 250 },
  });

  assert.equal(view.totalCount, 7);
  assert.equal(view.recent.length, 5);
  assert.equal(view.recent[0].kind, "stack");
  if (view.recent[0].kind === "stack") {
    assert.equal(view.recent[0].id, "sec-q");
    assert.equal(view.recent[0].title, "Memory questions A–H");
    assert.equal(view.recent[0].touchedAt, 500);
    assert.deepEqual(
      view.recent[0].notes.map((n) => n.id),
      ["n2", "n3", "n1"],
    );
  }
  // Remaining 4 recent entries are loose notes (not stacks).
  assert.deepEqual(
    view.recent.slice(1).map((e) => ({ kind: e.kind, id: e.id })),
    [
      { kind: "note", id: "n4" },
      { kind: "note", id: "n5" },
      { kind: "note", id: "n6" },
      { kind: "note", id: "n7" },
    ],
  );
  assert.equal(view.settled.length, 0);
});

test("a section with a single note stays a single note row, and pinning one of two leaves the other unstacked", () => {
  const view = buildNavNotes({
    notes: [
      { id: "s1", title: "Only child", text: "Only child", parent: "sec-1" },
      { id: "a1", title: "Pinned child", text: "Pinned child", parent: "sec-2" },
      { id: "a2", title: "Remaining child", text: "Remaining child", parent: "sec-2" },
    ],
    sections: [
      { id: "sec-1", title: "Solo section" },
      { id: "sec-2", title: "Pair section" },
    ],
    pinnedIds: ["a1"],
  });

  assert.deepEqual(
    view.pinned.map((n) => n.id),
    ["a1"],
  );
  assert.deepEqual(
    view.recent.map((e) => ({ kind: e.kind, id: e.id })),
    [
      { kind: "note", id: "s1" },
      { kind: "note", id: "a2" },
    ],
  );
});

test("recent keeps the 5 most recently touched entries and puts overflow into settled", () => {
  assert.equal(RECENT_NOTES_LIMIT, 5);
  const notes = Array.from({ length: 8 }, (_, i) => ({
    id: `n${i + 1}`,
    title: `Note ${i + 1}`,
    text: `Note ${i + 1}`,
  }));
  const touchedAt = {
    n1: 10,
    n2: 80,
    n3: 20,
    n4: 70,
    n5: 30,
    n6: 60,
    n7: 40,
    n8: 50,
  };
  const view = buildNavNotes({ notes, sections: [], touchedAt });

  assert.deepEqual(
    view.recent.map((e) => e.id),
    ["n2", "n4", "n6", "n8", "n7"],
  );
  assert.deepEqual(
    view.settled.map((e) => e.id),
    ["n5", "n3", "n1"],
  );
  assert.equal(view.settledNoteCount, 3);
  assert.equal(view.totalCount, 8);
});

test("hand-settling moves a note or stack to settled; touching later wakes it", () => {
  const notes = [
    { id: "n1", title: "One", text: "One" },
    { id: "s1", title: "Stack A", text: "Stack A", parent: "sec" },
    { id: "s2", title: "Stack B", text: "Stack B", parent: "sec" },
    { id: "n2", title: "Two", text: "Two" },
  ];
  const sections = [{ id: "sec", title: "Questions" }];

  let settled = settleNote({}, "n1", 1000);
  settled = settleNotes(settled, ["s1", "s2"], 1000);
  let touched = { n1: 900, s1: 800, s2: 850, n2: 700 };

  assert.equal(isNoteHandSettled("n1", settled, touched), true);
  assert.equal(isNoteHandSettled("n1", settled, { n1: 1000 }), true);

  const viewSettled = buildNavNotes({ notes, sections, settled, touchedAt: touched });
  assert.deepEqual(
    viewSettled.recent.map((e) => e.id),
    ["n2"],
  );
  assert.equal(viewSettled.settled.length, 2);
  assert.equal(viewSettled.settledNoteCount, 3);
  assert.ok(viewSettled.settled.some((e) => e.kind === "stack" && e.id === "sec" && e.settled));
  assert.ok(viewSettled.settled.some((e) => e.kind === "note" && e.id === "n1" && e.settled));

  // Touching n1 strictly after settledAt wakes it.
  touched = touchNote(touched, "n1", 1001);
  assert.equal(isNoteHandSettled("n1", settled, touched), false);
  const viewWoken = buildNavNotes({ notes, sections, settled, touchedAt: touched });
  assert.deepEqual(
    viewWoken.recent.map((e) => e.id),
    ["n1", "n2"],
  );
  assert.equal(viewWoken.settledNoteCount, 2);

  // Explicit unsettle restores the whole stack.
  settled = unsettleNotes(unsettleNote(settled, "n1"), ["s1", "s2"]);
  const viewRestored = buildNavNotes({ notes, sections, settled, touchedAt: touched });
  assert.equal(viewRestored.settled.length, 0);
  assert.equal(viewRestored.settledNoteCount, 0);
});

test("detectTouchedNoteIds tracks newly added and edited stickies without touching restored notes", () => {
  const initialElements: BoardElement[] = [sticky("k1", "Loaded note"), sticky("k2", "Second loaded")];
  // Board restore has empty bornAt: nothing should be flagged as touched.
  const onRestore = detectTouchedNoteIds(new Map(), initialElements, {});
  assert.deepEqual(onRestore.touchedIds, []);

  // Adding k3 (present in bornAt) and editing k1 flags both.
  const nextElements: BoardElement[] = [
    sticky("k1", "Loaded note (edited)"),
    sticky("k2", "Second loaded"),
    sticky("k3", "Brand new note"),
  ];
  const onEditAndAdd = detectTouchedNoteIds(onRestore.nextStickies, nextElements, { k3: 1234 });
  assert.deepEqual(onEditAndAdd.touchedIds, ["k1", "k3"]);
});

test("formatNoteAge renders compact ages", () => {
  const now = 1_700_000_000_000;
  assert.equal(formatNoteAge(null, now), "");
  assert.equal(formatNoteAge(now - 10_000, now), "now");
  assert.equal(formatNoteAge(now - 5 * 60_000, now), "5m");
  assert.equal(formatNoteAge(now - 4 * 3_600_000, now), "4h");
  assert.equal(formatNoteAge(now - 3 * 86_400_000, now), "3d");
});

test("per-workdesk localStorage persistence isolates workdesks and survives blocked storage", () => {
  const backing = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
  };
  const g = globalThis as { localStorage?: unknown };
  const prev = g.localStorage;
  g.localStorage = mockStorage;
  try {
    savePinnedNotes("wd-1", ["n1", "n2"]);
    savePinnedNotes("wd-2", ["n9"]);
    assert.deepEqual(loadPinnedNotes("wd-1"), ["n1", "n2"]);
    assert.deepEqual(loadPinnedNotes("wd-2"), ["n9"]);

    saveSettledNotes("wd-1", { n3: 5000 });
    assert.deepEqual(loadSettledNotes("wd-1"), { n3: 5000 });
    assert.deepEqual(loadSettledNotes("wd-2"), {});

    saveTouchedNotes("wd-1", { n1: 7000 });
    assert.deepEqual(loadTouchedNotes("wd-1"), { n1: 7000 });
    assert.deepEqual(loadTouchedNotes("wd-2"), {});

    // Blocked storage must not throw.
    g.localStorage = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    assert.deepEqual(loadPinnedNotes("wd-1"), []);
    assert.deepEqual(loadSettledNotes("wd-1"), {});
    assert.deepEqual(loadTouchedNotes("wd-1"), {});
    savePinnedNotes("wd-1", ["n1"]);
    saveSettledNotes("wd-1", { n1: 1 });
    saveTouchedNotes("wd-1", { n1: 1 });
  } finally {
    if (prev === undefined) delete g.localStorage;
    else g.localStorage = prev;
  }
});

test("blank unpinned notes fold out of recent into settled while pinned blank notes stay visible", () => {
  const view = buildNavNotes({
    notes: [
      { id: "real", title: "Release checklist", text: "Release checklist" },
      { id: "blank-1", title: "Empty note", text: "" },
      { id: "blank-2", title: "Empty note", text: "   \n  " },
      { id: "blank-pin", title: "Empty note", text: "" },
    ],
    sections: [],
    pinnedIds: ["blank-pin"],
    touchedAt: { real: 100, "blank-1": 500, "blank-2": 400 },
  });
  assert.deepEqual(view.pinned.map((n) => n.id), ["blank-pin"]);
  assert.deepEqual(view.recent.map((e) => e.id), ["real"]);
  assert.deepEqual(view.settled.map((e) => e.id), ["blank-1", "blank-2"]);
  assert.equal(view.settledNoteCount, 2);
});
