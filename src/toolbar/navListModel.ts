/**
 * How the index panel's lists read and fold. Pure (its storage aside), so it's
 * tested without a DOM. The rail's "what's open" lists use the same rows.
 */

/** What a row's mark on the right says. */
export type RowMark = "need" | "run" | "unread";

/** A folder's lists, each with its own arrow. */
export type NavList = "chats" | "terminals" | "worktrees" | "archived";

/** What you use is open; what you look up now and then waits folded. */
const OPEN_BY_DEFAULT: Record<NavList, boolean> = { chats: true, terminals: true, worktrees: false, archived: false };

export type NavFolds = Record<string, boolean>;

export const foldKey = (folder: string, list: NavList): string => `${list}:${folder}`;

export function isListOpen(folds: NavFolds, folder: string, list: NavList): boolean {
  return folds[foldKey(folder, list)] ?? OPEN_BY_DEFAULT[list];
}

const FOLDS_KEY = "feynest-nav-lists-open:v1:";

/** A workdesk's own folds: only what you changed is kept. */
export function loadFolds(workdesk: string): NavFolds {
  if (!workdesk) return {};
  try {
    const value: unknown = JSON.parse(globalThis.localStorage?.getItem(`${FOLDS_KEY}${workdesk}`) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((e): e is [string, boolean] => typeof e[1] === "boolean"));
  } catch {
    return {};
  }
}

export function saveFolds(workdesk: string, folds: NavFolds): void {
  if (!workdesk) return;
  try {
    globalThis.localStorage?.setItem(`${FOLDS_KEY}${workdesk}`, JSON.stringify(folds));
  } catch {
    // Storage blocked or full: the fold still holds for this run.
  }
}

/**
 * A folder's chats in reading order: what needs you, then your starred ones,
 * then what's running, then new replies, then the rest. Within each, the order
 * they came in, so a row only moves when its own state does.
 */
export function orderChats<T extends object>(items: readonly T[], markOf: (item: T) => RowMark | null): T[] {
  const rank = (item: T): number => {
    const mark = markOf(item);
    if (mark === "need") return 0;
    if ("starred" in item && item.starred) return 1;
    return mark === "run" ? 2 : mark === "unread" ? 3 : 4;
  };
  return items
    .map((item, at) => ({ item, at, rank: rank(item) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map((x) => x.item);
}

const MARKS: readonly RowMark[] = ["need", "run", "unread"];

/** What a folded list still tells you: each kind of mark in it once, most pressing first. */
export function foldedMarks(marks: readonly (RowMark | null)[]): RowMark[] {
  return MARKS.filter((kind) => marks.includes(kind));
}

/** A count that keeps its width in a small button: 950, 1.2k, 14k, 2.1m. */
export function shortCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  const scaled = (value: number, unit: string) => {
    const shown = value < 10 ? Math.floor(value * 10) / 10 : Math.floor(value);
    return `${shown}${unit}`;
  };
  if (n < 1000) return String(Math.round(n));
  if (n < 1_000_000) return scaled(n / 1000, "k");
  return scaled(n / 1_000_000, "m");
}

const RUNTIMES = new Set(["node", "python", "python2", "python3", "ruby", "perl", "php", "sh", "bash", "zsh", "env"]);
const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "deno", "npx", "make", "cargo", "go", "docker", "git", "brew", "uv", "poetry", "just"]);
const NAME_MAX = 22;

/** The words of a command line, quotes kept together. */
function words(line: string): string[] {
  return (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])(.*)\1$/, "$2"));
}

const baseName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const programName = (path: string): string => baseName(path).replace(/^-/, "").replace(/\.(?:c|m)?[jt]s$|\.py$|\.rb$|\.sh$/i, "").replace(/-cli$/i, "");

/**
 * What's running in a terminal, as you'd say it. The process list has the
 * whole line ("node /…/node_modules/.bin/vite --port 3000"); the row has
 * room for "vite".
 */
export function commandName(line: string | null | undefined): string {
  const all = words(line?.trim() ?? "");
  if (all.length === 0) return "";
  let at = 0;
  // Past a runtime and its flags, to the script it was given.
  while (at < all.length - 1 && RUNTIMES.has(programName(all[at]).toLowerCase())) {
    const module = all.indexOf("-m", at + 1);
    let next = module >= 0 && module < all.length - 1 ? module + 1 : at + 1;
    while (next < all.length && (all[next].startsWith("-") || /^\w+=/.test(all[next]))) next += 1;
    if (next >= all.length) break;
    at = next;
  }
  const program = programName(all[at]);
  const said = [program];
  if (RUNNERS.has(program.toLowerCase())) {
    for (const word of all.slice(at + 1, at + 3)) {
      if (word.startsWith("-") || /[\\/]/.test(word)) break;
      said.push(word);
    }
  }
  const name = said.join(" ");
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1)}…` : name;
}

/**
 * Names for a folder's terminals. Most are just "Terminal", so ones that
 * share a name are numbered in tile order; one you named keeps its name.
 */
export function numberNames(names: readonly string[]): string[] {
  const total = new Map<string, number>();
  for (const name of names) total.set(name, (total.get(name) ?? 0) + 1);
  const seen = new Map<string, number>();
  return names.map((name) => {
    if ((total.get(name) ?? 0) < 2) return name;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return `${name} ${n}`;
  });
}

/** A priority prefix fits beside More; when everything fits, reclaim More's space.
 * Widths include the actual translated labels and badges measured by the strip.
 */
export function folderPlaceCount(width: number, widths: readonly number[], moreWidth: number, gap = 4): number {
  if (!widths.length) return 0;
  const needed = (n: number, more: boolean) => widths.slice(0, n).reduce((sum, w) => sum + w, 0)
    + (more ? moreWidth : 0) + Math.max(0, n + Number(more) - 1) * gap;
  if (needed(widths.length, false) <= width) return widths.length;
  let n = Math.min(2, widths.length);
  while (n < widths.length - 1 && needed(n + 1, true) <= width) n++;
  return n;
}
