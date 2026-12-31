import type { BoardElement, BoardSection, BoardSticky } from "../types/board";
import { noteTitle } from "../board/noteText";

/**
 * Pure model and per-workdesk localStorage persistence for the Navigator's
 * Notes section: pinned notes on top, section-based stacks (`BoardBase.parent`
 * → `BoardSection.title`), 5 most recently touched notes/stacks, and settled /
 * overflow notes folded under "Show all n / Settled · n".
 */

export const RECENT_NOTES_LIMIT = 5;

const PINNED_KEY_PREFIX = "feynest.nav.pinnedNotes.v1:";
const SETTLED_KEY_PREFIX = "feynest.nav.settledNotes.v1:";
const TOUCHED_KEY_PREFIX = "feynest.nav.touchedNotes.v1:";

export interface NavNoteInput {
  id: string;
  title: string;
  text: string;
  parent?: string;
}

export interface NavSectionInput {
  id: string;
  title: string;
}

export interface NavNoteItem {
  kind: "note";
  id: string;
  title: string;
  text: string;
  pinned: boolean;
  settled: boolean;
  touchedAt: number | null;
  sectionId?: string;
  sectionTitle?: string;
}

export interface NavNoteStack {
  kind: "stack";
  id: string;
  title: string;
  notes: NavNoteItem[];
  touchedAt: number | null;
  settled: boolean;
}

export type NavNoteEntry = NavNoteItem | NavNoteStack;

export interface NavNotesView {
  /** Total number of notes (stickies) on the board. */
  totalCount: number;
  /** Pinned notes, in pin order, always on top. */
  pinned: NavNoteItem[];
  /** Up to `recentLimit` active (unpinned, unsettled) entries, newest touched first. */
  recent: NavNoteEntry[];
  /** Active entries beyond `recentLimit` plus hand-settled entries. */
  settled: NavNoteEntry[];
  /** Number of individual notes inside `settled`. */
  settledNoteCount: number;
}

export interface BuildNavNotesInput {
  notes: readonly NavNoteInput[];
  sections: readonly NavSectionInput[];
  pinnedIds?: readonly string[];
  settled?: Readonly<Record<string, number>>;
  touchedAt?: Readonly<Record<string, number>>;
  recentLimit?: number;
  untitledSection?: string;
}

const isSticky = (e: BoardElement): e is BoardSticky => e.type === "sticky";
const isSection = (e: BoardElement): e is BoardSection => e.type === "section";

/** Extract sticky notes and board sections from the workdesk's board elements. */
export function extractNavNotes(
  elements: readonly BoardElement[],
  emptyTitle: string,
): { notes: NavNoteInput[]; sections: NavSectionInput[] } {
  const notes: NavNoteInput[] = [];
  const sections: NavSectionInput[] = [];
  for (const el of elements) {
    if (isSticky(el)) {
      notes.push({
        id: el.id,
        title: noteTitle(el.text, emptyTitle),
        text: el.text,
        parent: el.parent,
      });
    } else if (isSection(el)) {
      sections.push({ id: el.id, title: el.title });
    }
  }
  return { notes, sections };
}

/**
 * Detect sticky notes that were added (recorded in `bornAt`) or whose text
 * changed since `prevStickies`. Restoring a board (`bornAt` empty, ids unseen)
 * does not mark existing notes as touched.
 */
export function detectTouchedNoteIds(
  prevStickies: ReadonlyMap<string, string>,
  nextElements: readonly BoardElement[],
  bornAt: Readonly<Record<string, number>>,
): { touchedIds: string[]; nextStickies: Map<string, string> } {
  const touchedIds: string[] = [];
  const nextStickies = new Map<string, string>();
  for (const el of nextElements) {
    if (!isSticky(el)) continue;
    nextStickies.set(el.id, el.text);
    const prevText = prevStickies.get(el.id);
    if (prevText === undefined) {
      if (Object.prototype.hasOwnProperty.call(bornAt, el.id)) {
        touchedIds.push(el.id);
      }
    } else if (prevText !== el.text) {
      touchedIds.push(el.id);
    }
  }
  return { touchedIds, nextStickies };
}

export function normalizePinnedNotes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) seen.add(item);
  }
  return [...seen];
}

export function togglePinnedNote(pinned: readonly string[], noteId: string): string[] {
  return pinned.includes(noteId) ? pinned.filter((id) => id !== noteId) : [...pinned, noteId];
}

export function normalizeTimestampMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k.trim().length > 0 && typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[k] = v;
    }
  }
  return out;
}

export function touchNote(
  map: Readonly<Record<string, number>>,
  noteId: string,
  now = Date.now(),
): Record<string, number> {
  if (!noteId) return { ...map };
  const prev = map[noteId];
  const next = typeof prev === "number" && Number.isFinite(prev) ? Math.max(prev, now) : now;
  return { ...map, [noteId]: next };
}

export function touchNotes(
  map: Readonly<Record<string, number>>,
  noteIds: readonly string[],
  now = Date.now(),
): Record<string, number> {
  if (noteIds.length === 0) return { ...map };
  const out: Record<string, number> = { ...map };
  for (const id of noteIds) {
    if (!id) continue;
    const prev = out[id];
    out[id] = typeof prev === "number" && Number.isFinite(prev) ? Math.max(prev, now) : now;
  }
  return out;
}

export function settleNote(
  settled: Readonly<Record<string, number>>,
  noteId: string,
  now = Date.now(),
): Record<string, number> {
  if (!noteId) return { ...settled };
  return { ...settled, [noteId]: now };
}

export function settleNotes(
  settled: Readonly<Record<string, number>>,
  noteIds: readonly string[],
  now = Date.now(),
): Record<string, number> {
  if (noteIds.length === 0) return { ...settled };
  const out: Record<string, number> = { ...settled };
  for (const id of noteIds) {
    if (id) out[id] = now;
  }
  return out;
}

export function unsettleNote(
  settled: Readonly<Record<string, number>>,
  noteId: string,
): Record<string, number> {
  if (!(noteId in settled)) return { ...settled };
  const out = { ...settled };
  delete out[noteId];
  return out;
}

export function unsettleNotes(
  settled: Readonly<Record<string, number>>,
  noteIds: readonly string[],
): Record<string, number> {
  const out = { ...settled };
  for (const id of noteIds) delete out[id];
  return out;
}

/**
 * A note is hand-settled when recorded in `settled` and not touched strictly
 * after its `settledAt` timestamp. Touching (editing/opening) it later wakes it.
 */
export function isNoteHandSettled(
  noteId: string,
  settled: Readonly<Record<string, number>>,
  touchedAt: Readonly<Record<string, number>>,
): boolean {
  const settledAt = settled[noteId];
  if (typeof settledAt !== "number" || !Number.isFinite(settledAt)) return false;
  const touched = touchedAt[noteId];
  if (typeof touched === "number" && Number.isFinite(touched) && touched > settledAt) {
    return false;
  }
  return true;
}

interface IndexedNote {
  item: NavNoteItem;
  order: number;
  sortTime: number | null;
}

function compareTimed(
  a: { sortTime: number | null; order: number },
  b: { sortTime: number | null; order: number },
): number {
  if (a.sortTime !== null && b.sortTime !== null) {
    if (b.sortTime !== a.sortTime) return b.sortTime - a.sortTime;
  } else if (a.sortTime !== null) {
    return -1;
  } else if (b.sortTime !== null) {
    return 1;
  }
  return a.order - b.order;
}

function maxTime(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

function groupIntoEntries(
  items: readonly IndexedNote[],
  sectionTitleById: ReadonlyMap<string, string>,
  settledFlag: boolean,
): NavNoteEntry[] {
  const bySection = new Map<string, IndexedNote[]>();
  const loose: IndexedNote[] = [];

  for (const entry of items) {
    const sid = entry.item.sectionId;
    if (sid && sectionTitleById.has(sid)) {
      const bucket = bySection.get(sid);
      if (bucket) bucket.push(entry);
      else bySection.set(sid, [entry]);
    } else {
      loose.push(entry);
    }
  }

  const combined: Array<{ entry: NavNoteEntry; sortTime: number | null; order: number }> = [];

  for (const entry of loose) {
    combined.push({ entry: entry.item, sortTime: entry.sortTime, order: entry.order });
  }

  for (const [sectionId, group] of bySection) {
    if (group.length === 1) {
      combined.push({ entry: group[0].item, sortTime: group[0].sortTime, order: group[0].order });
      continue;
    }
    const sortedMembers = [...group].sort(compareTimed);
    let touchedAt: number | null = null;
    let sortTime: number | null = null;
    let minOrder = sortedMembers[0].order;
    for (const m of sortedMembers) {
      touchedAt = maxTime(touchedAt, m.item.touchedAt);
      sortTime = maxTime(sortTime, m.sortTime);
      if (m.order < minOrder) minOrder = m.order;
    }
    const stack: NavNoteStack = {
      kind: "stack",
      id: sectionId,
      title: sectionTitleById.get(sectionId)!,
      notes: sortedMembers.map((m) => m.item),
      touchedAt,
      settled: settledFlag,
    };
    combined.push({ entry: stack, sortTime, order: minOrder });
  }

  combined.sort(compareTimed);
  return combined.map((c) => c.entry);
}

/**
 * Partition and order the board's notes into pinned (top), recent (up to 5,
 * with board sections folded into stacks), and settled (overflow + hand-settled).
 */
export function buildNavNotes(input: BuildNavNotesInput): NavNotesView {
  const pinnedIds = input.pinnedIds ?? [];
  const settledMap = input.settled ?? {};
  const touchedMap = input.touchedAt ?? {};
  const limit = Math.max(0, input.recentLimit ?? RECENT_NOTES_LIMIT);
  const untitledSection = input.untitledSection ?? "Section";

  const sectionTitleById = new Map<string, string>();
  for (const s of input.sections) {
    sectionTitleById.set(s.id, s.title.trim() || untitledSection);
  }

  const pinIndex = new Map<string, number>();
  pinnedIds.forEach((id, idx) => {
    if (!pinIndex.has(id)) pinIndex.set(id, idx);
  });

  const pinnedIndexed: Array<{ item: NavNoteItem; pinOrder: number }> = [];
  const activeItems: IndexedNote[] = [];
  const handSettledItems: IndexedNote[] = [];

  input.notes.forEach((note, order) => {
    const rawTouched = touchedMap[note.id];
    const touchedAt =
      typeof rawTouched === "number" && Number.isFinite(rawTouched) && rawTouched > 0
        ? rawTouched
        : null;
    const sectionId = note.parent && sectionTitleById.has(note.parent) ? note.parent : undefined;
    const sectionTitle = sectionId ? sectionTitleById.get(sectionId) : undefined;

    const pinOrder = pinIndex.get(note.id);
    if (pinOrder !== undefined) {
      pinnedIndexed.push({
        pinOrder,
        item: {
          kind: "note",
          id: note.id,
          title: note.title,
          text: note.text,
          pinned: true,
          settled: false,
          touchedAt,
          sectionId,
          sectionTitle,
        },
      });
      return;
    }

    const isEmptyNote = note.text.trim().length === 0;
    if (isEmptyNote || isNoteHandSettled(note.id, settledMap, touchedMap)) {
      const settledAt = settledMap[note.id];
      handSettledItems.push({
        order,
        sortTime: maxTime(touchedAt, typeof settledAt === "number" ? settledAt : null),
        item: {
          kind: "note",
          id: note.id,
          title: note.title,
          text: note.text,
          pinned: false,
          settled: !isEmptyNote,
          touchedAt,
          sectionId,
          sectionTitle,
        },
      });
      return;
    }

    activeItems.push({
      order,
      sortTime: touchedAt,
      item: {
        kind: "note",
        id: note.id,
        title: note.title,
        text: note.text,
        pinned: false,
        settled: false,
        touchedAt,
        sectionId,
        sectionTitle,
      },
    });
  });

  pinnedIndexed.sort((a, b) => a.pinOrder - b.pinOrder);
  const pinned = pinnedIndexed.map((p) => p.item);

  const activeEntries = groupIntoEntries(activeItems, sectionTitleById, false);
  const recent = activeEntries.slice(0, limit);
  const overflow = activeEntries.slice(limit);

  const handSettledEntries = groupIntoEntries(handSettledItems, sectionTitleById, true);
  const settled = [...overflow, ...handSettledEntries];

  let settledNoteCount = 0;
  for (const entry of settled) {
    settledNoteCount += entry.kind === "stack" ? entry.notes.length : 1;
  }

  return {
    totalCount: input.notes.length,
    pinned,
    recent,
    settled,
    settledNoteCount,
  };
}

/** Compact relative age for a note's touchedAt stamp ("now", "5m", "4h", "2d", "3w"). */
export function formatNoteAge(ts: number | null, now = Date.now()): string {
  if (ts === null || !Number.isFinite(ts) || ts <= 0) return "";
  const ms = Math.max(0, now - ts);
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return "now";
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo`;
  return `${Math.floor(months / 12)}y`;
}

function storage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return (globalThis as { localStorage?: Storage }).localStorage ?? null;
  } catch {
    return null;
  }
}

function workdeskKey(prefix: string, workdeskId: string): string {
  const id = workdeskId.trim() || "default";
  return `${prefix}${id}`;
}

export function loadPinnedNotes(workdeskId: string): string[] {
  try {
    const raw = storage()?.getItem(workdeskKey(PINNED_KEY_PREFIX, workdeskId));
    if (!raw) return [];
    return normalizePinnedNotes(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function savePinnedNotes(workdeskId: string, pinned: readonly string[]): void {
  try {
    storage()?.setItem(workdeskKey(PINNED_KEY_PREFIX, workdeskId), JSON.stringify(pinned));
  } catch {
    // Storage full or blocked: pins stay active for this session.
  }
}

export function loadSettledNotes(workdeskId: string): Record<string, number> {
  try {
    const raw = storage()?.getItem(workdeskKey(SETTLED_KEY_PREFIX, workdeskId));
    if (!raw) return {};
    return normalizeTimestampMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveSettledNotes(
  workdeskId: string,
  settled: Readonly<Record<string, number>>,
): void {
  try {
    storage()?.setItem(workdeskKey(SETTLED_KEY_PREFIX, workdeskId), JSON.stringify(settled));
  } catch {
    // Storage full or blocked: settled state stays active for this session.
  }
}

export function loadTouchedNotes(workdeskId: string): Record<string, number> {
  try {
    const raw = storage()?.getItem(workdeskKey(TOUCHED_KEY_PREFIX, workdeskId));
    if (!raw) return {};
    return normalizeTimestampMap(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function saveTouchedNotes(
  workdeskId: string,
  touchedAt: Readonly<Record<string, number>>,
): void {
  try {
    storage()?.setItem(workdeskKey(TOUCHED_KEY_PREFIX, workdeskId), JSON.stringify(touchedAt));
  } catch {
    // Storage full or blocked: touchedAt stays active for this session.
  }
}
