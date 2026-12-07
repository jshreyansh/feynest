import test from "node:test";
import assert from "node:assert/strict";
import { commandMatchCount, commandRows, matchRange, moveSelection, pushRecent, rankCommands, type MenuLayout } from "../src/toolbar/nodeMenuModel";
import type { CommandSection, PaletteCommand } from "../src/components/CommandPalette/commandRegistry";

const ORDER: CommandSection[] = ["action", "canvas", "terminal", "project", "waypoint"];
const cmd = (id: string, section: CommandSection, title: string, extra: Partial<PaletteCommand> = {}): PaletteCommand => ({ id, section, title, perform: () => {}, ...extra });
const COMMANDS = [
  cmd("toggle-hub", "action", "Open the Hub", { hint: "⌘ ⇧ J" }),
  cmd("refresh-terminal-rendering", "action", "Refresh terminal rendering"),
  cmd("star-focused-terminal", "action", "Star focused terminal"),
  cmd("toggle-theme", "action", "Switch light and dark theme"),
  cmd("canvas:new", "canvas", "New workdesk"),
  cmd("terminal:t1", "terminal", "Terminal 3", { subtitle: "tacit-cm · main" }),
  cmd("terminal:t2", "terminal", "Codex 1", { subtitle: "feynest-business · main" }),
  cmd("project:p1", "project", "tacit-cm", { subtitle: "/Users/me/tacit-cm" }),
];

test("typing in the All tab lists matching terminals, then commands", () => {
  const groups = commandRows("all", "term", COMMANDS, [], ORDER);
  assert.deepEqual(groups.map((g) => g.id), ["terminals", "commands"]);
  assert.deepEqual(groups[0].commands.map((c) => c.id), ["terminal:t1"]);
  assert.ok(groups[1].commands.some((c) => c.id === "refresh-terminal-rendering"));
  assert.ok(!groups.flatMap((g) => g.commands).some((c) => c.id === "toggle-hub"));
});

test("with no search, All shows the recent commands that still exist, newest first", () => {
  assert.deepEqual(commandRows("all", "", COMMANDS, [], ORDER), []);
  const groups = commandRows("all", "", COMMANDS, ["toggle-theme", "gone", "toggle-hub"], ORDER);
  assert.deepEqual(groups, [{ id: "recent", commands: [COMMANDS[3], COMMANDS[0]] }]);
  assert.deepEqual(pushRecent(["a", "b", "c"], "b"), ["b", "a", "c"]);
  assert.deepEqual(pushRecent(["a", "b", "c"], "d"), ["d", "a", "b"]);
});

test("the Commands tab lists every command by section, and every match when searching", () => {
  const groups = commandRows("commands", "", COMMANDS, [], ORDER);
  assert.deepEqual(groups.map((g) => g.id), ["action", "canvas", "terminal", "project"]);
  assert.equal(groups.flatMap((g) => g.commands).length, COMMANDS.length);
  assert.equal(commandMatchCount(COMMANDS, ""), COMMANDS.length);
  const ranked = commandRows("commands", "theme", COMMANDS, [], ORDER);
  assert.equal(ranked[0].commands[0].id, "toggle-theme");
  assert.deepEqual(commandRows("agents", "term", COMMANDS, [], ORDER), []);
  assert.equal(rankCommands(COMMANDS, "zzzz").length, 0);
});

test("arrows move along the tiles, between grids by column, and into the rows and back", () => {
  // Agents: 4 tiles; tools: 4 tiles; then 3 rows.
  const layout: MenuLayout = { grids: [4, 4], rows: 3 };
  assert.equal(moveSelection(layout, 0, "ArrowRight"), 1);
  assert.equal(moveSelection(layout, 3, "ArrowRight"), 4); // on into the tools
  assert.equal(moveSelection(layout, 0, "ArrowLeft"), 0);
  assert.equal(moveSelection(layout, 2, "ArrowDown"), 6); // same column in Tools
  assert.equal(moveSelection(layout, 6, "ArrowUp"), 2);
  assert.equal(moveSelection(layout, 6, "ArrowDown"), 8); // into the rows
  assert.equal(moveSelection(layout, 8, "ArrowUp"), 4); // back to the last line's first tile
  assert.equal(moveSelection(layout, 10, "ArrowDown"), 10); // no wrap
  assert.equal(moveSelection(layout, 9, "ArrowLeft"), 9); // ← → are the field's in rows
  assert.equal(moveSelection(layout, 0, "ArrowUp"), 0);
});

test("a grid longer than a line, an empty grid, and rows only", () => {
  const wide: MenuLayout = { grids: [8, 0], rows: 2 };
  assert.equal(moveSelection(wide, 1, "ArrowDown"), 7); // the second line is shorter: its last tile
  assert.equal(moveSelection(wide, 7, "ArrowDown"), 8);
  assert.equal(moveSelection(wide, 7, "ArrowUp"), 1);
  assert.equal(moveSelection(wide, 8, "ArrowUp"), 6);
  const toolsOnly: MenuLayout = { grids: [0, 1], rows: 2 };
  assert.equal(moveSelection(toolsOnly, 0, "ArrowDown"), 1);
  assert.equal(moveSelection(toolsOnly, 1, "ArrowUp"), 0);
  const rowsOnly: MenuLayout = { grids: [0, 0], rows: 3 };
  assert.equal(moveSelection(rowsOnly, 0, "ArrowDown"), 1);
  assert.equal(moveSelection(rowsOnly, 0, "ArrowUp"), 0);
  assert.equal(moveSelection({ grids: [0, 0], rows: 0 }, 0, "ArrowDown"), 0);
});

test("the underline marks a plain match only", () => {
  assert.deepEqual(matchRange("Refresh terminal rendering", "TERM"), [8, 12]);
  assert.equal(matchRange("Open the Hub", "oth"), null);
  assert.equal(matchRange("Open the Hub", " "), null);
});
