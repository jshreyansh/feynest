import { fuzzyScore } from "../utils/fuzzyScore";
import type { CommandSection, PaletteCommand } from "../components/CommandPalette/commandRegistry";

/**
 * The All Nodes menu's search (T-82): one field for the node tiles and the
 * commands that were the ⌘P palette. Pure, so the ranking and the arrow keys
 * can be tested without the page.
 */

export type NodeMenuTab = "all" | "agents" | "tools" | "commands";

/** Tiles in a row of the menu's grids. */
export const TILE_COLUMNS = 6;

/** In the All tab, while searching, at most this many of each kind of row. */
const MAX_TERMINALS = 6;
const MAX_COMMANDS = 8;

const SECTION_BOOST: Record<CommandSection, number> = {
  // Settings or the theme should beat a tab toggle when it's ambiguous;
  // places (terminals, folders) in the middle; waypoints, being modal, last.
  action: 1.15,
  canvas: 1.05,
  terminal: 1.1,
  project: 1.0,
  waypoint: 0.9,
};

/** Commands matching the query, best first; with no query, all of them in registry order. */
export function rankCommands(commands: readonly PaletteCommand[], query: string): PaletteCommand[] {
  const q = query.trim();
  if (!q) return [...commands];
  return commands
    .map((command) => ({
      command,
      score: fuzzyScore(command.subtitle ? `${command.title} ${command.subtitle}` : command.title, q, command.keywords) * SECTION_BOOST[command.section],
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.command);
}

export type RowGroup = { id: "recent" | "terminals" | "commands" | CommandSection; commands: PaletteCommand[] };

/**
 * The rows under the tiles. All tab: the commands last run while the search
 * is empty, and matching terminals then commands while typing. Commands tab:
 * every command by section, or every match ranked. Agents and Tools: none.
 */
export function commandRows(tab: NodeMenuTab, query: string, commands: readonly PaletteCommand[], recent: readonly string[], sectionOrder: readonly CommandSection[]): RowGroup[] {
  if (tab === "agents" || tab === "tools") return [];
  const searching = query.trim() !== "";
  if (tab === "commands") {
    if (searching) {
      const ranked = rankCommands(commands, query);
      return ranked.length ? [{ id: "commands", commands: ranked }] : [];
    }
    return sectionOrder
      .map((section) => ({ id: section, commands: commands.filter((c) => c.section === section) }))
      .filter((g) => g.commands.length > 0);
  }
  if (!searching) {
    const byId = new Map(commands.map((c) => [c.id, c]));
    const shown = recent.map((id) => byId.get(id)).filter((c): c is PaletteCommand => !!c);
    return shown.length ? [{ id: "recent", commands: shown }] : [];
  }
  const ranked = rankCommands(commands, query);
  const terminals = ranked.filter((c) => c.section === "terminal").slice(0, MAX_TERMINALS);
  const others = ranked.filter((c) => c.section !== "terminal").slice(0, MAX_COMMANDS);
  return [
    ...(terminals.length ? [{ id: "terminals" as const, commands: terminals }] : []),
    ...(others.length ? [{ id: "commands" as const, commands: others }] : []),
  ];
}

/** How many commands match, for the Commands tab's count. */
export function commandMatchCount(commands: readonly PaletteCommand[], query: string): number {
  return query.trim() ? rankCommands(commands, query).length : commands.length;
}

/** The last commands run, newest first, without repeats. */
export function pushRecent(recent: readonly string[], id: string, max = 3): string[] {
  return [id, ...recent.filter((r) => r !== id)].slice(0, max);
}

/**
 * The menu as the arrow keys see it: the tile grids in order (their sizes),
 * then the rows. A selection is one index across all of them, tiles first.
 */
export type MenuLayout = { grids: readonly number[]; rows: number };

export type MenuKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

function tileCount(layout: MenuLayout): number {
  return layout.grids.reduce((a, b) => a + b, 0);
}

/** Which grid an index across the tiles falls in, and where in it. */
function locate(layout: MenuLayout, index: number): { grid: number; start: number; at: number } {
  let start = 0;
  for (let grid = 0; grid < layout.grids.length; grid++) {
    if (index < start + layout.grids[grid]) return { grid, start, at: index - start };
    start += layout.grids[grid];
  }
  return { grid: -1, start, at: index - start };
}

export function isTileIndex(layout: MenuLayout, index: number): boolean {
  return index >= 0 && index < tileCount(layout);
}

/**
 * Where a key moves the selection. ← → step along the tiles (in rows they're
 * the field's own, and don't come here). ↓ goes down a grid, into the next
 * grid at the same column, then into the rows; ↑ the way back. The ends stay
 * put rather than wrapping, so holding a key doesn't loop.
 */
export function moveSelection(layout: MenuLayout, current: number, key: MenuKey): number {
  const tiles = tileCount(layout);
  const total = tiles + layout.rows;
  if (total === 0) return 0;
  const index = Math.min(Math.max(current, 0), total - 1);
  if (index >= tiles) {
    const row = index - tiles;
    if (key === "ArrowDown") return Math.min(index + 1, total - 1);
    if (key !== "ArrowUp") return index;
    if (row > 0) return index - 1;
    if (tiles === 0) return index;
    // Up from the first row: the first tile in the last line of the last grid.
    const last = layout.grids.length - 1 - [...layout.grids].reverse().findIndex((n) => n > 0);
    const start = layout.grids.slice(0, last).reduce((a, b) => a + b, 0);
    return start + Math.floor((layout.grids[last] - 1) / TILE_COLUMNS) * TILE_COLUMNS;
  }
  if (key === "ArrowLeft") return Math.max(index - 1, 0);
  if (key === "ArrowRight") return Math.min(index + 1, tiles - 1);
  const { grid, start, at } = locate(layout, index);
  const column = at % TILE_COLUMNS;
  if (key === "ArrowDown") {
    if (at + TILE_COLUMNS < layout.grids[grid]) return index + TILE_COLUMNS;
    // A shorter last line: its last tile, if the column has none.
    if (Math.floor(at / TILE_COLUMNS) < Math.floor((layout.grids[grid] - 1) / TILE_COLUMNS)) return start + layout.grids[grid] - 1;
    let next = grid + 1;
    while (next < layout.grids.length && layout.grids[next] === 0) next++;
    if (next < layout.grids.length) {
      const nextStart = layout.grids.slice(0, next).reduce((a, b) => a + b, 0);
      return nextStart + Math.min(column, layout.grids[next] - 1);
    }
    return layout.rows > 0 ? tiles : index;
  }
  // ArrowUp
  if (at - TILE_COLUMNS >= 0) return index - TILE_COLUMNS;
  let prev = grid - 1;
  while (prev >= 0 && layout.grids[prev] === 0) prev--;
  if (prev < 0) return index;
  const prevStart = layout.grids.slice(0, prev).reduce((a, b) => a + b, 0);
  const lastLine = Math.floor((layout.grids[prev] - 1) / TILE_COLUMNS) * TILE_COLUMNS;
  return prevStart + Math.min(lastLine + column, layout.grids[prev] - 1);
}

/** The part of `text` the query names, for underlining: only a plain substring match. */
export function matchRange(text: string, query: string): [number, number] | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const at = text.toLowerCase().indexOf(q);
  return at < 0 ? null : [at, at + q.length];
}
