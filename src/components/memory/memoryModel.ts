import type { CuratorReviewItem, CuratorSetupStatus } from "../../../shared/curator";
import type { LaunchBrief, LedgerEvent, MemoryKind, MemoryNote, MemoryScope, MemoryViewData } from "../../../shared/memory";

/**
 * The Memory panel's view model, pure so it can be tested: which notes sit
 * on which layer and shelf, who learned each one and from which task, what
 * an agent was given, and which curator suggestions wait on which layer.
 * The panel (src/components/MemoryView.tsx) only renders what this returns.
 */

export const LAYERS: readonly MemoryScope[] = ["you", "workdesk", "folder", "worktree"];

/** The place a layer belongs to, as the panel has it picked. */
export interface PanelPlace {
  workdeskId: string | null;
  folder: string | null;
  /** A linked worktree of `folder`, or null when the folder has none picked. */
  worktree: string | null;
}

/** A note an agent is given: active, or active but due a recheck. */
export const isLive = (n: MemoryNote): boolean => n.status === "active" || n.status === "recheck";

export const noteKey = (n: Pick<MemoryNote, "scope" | "name">): string => `${n.scope}/${n.name}`;

const newest = (a: MemoryNote, b: MemoryNote) => b.updated.localeCompare(a.updated);

/** Every note of one layer, whatever its status (native CLI memory is not a layer). */
export function notesOfLayer(data: MemoryViewData | null, scope: MemoryScope, worktree: string | null): MemoryNote[] {
  if (!data) return [];
  switch (scope) {
    case "you":
      return data.you;
    case "workdesk":
      return data.workdesk;
    case "folder":
      return data.folder;
    case "worktree":
      return data.worktrees.find((w) => w.path === worktree)?.notes ?? [];
  }
}

export interface LayerSplit {
  live: MemoryNote[];
  pending: MemoryNote[];
  outdated: MemoryNote[];
  archived: MemoryNote[];
}

export function splitByStatus(notes: readonly MemoryNote[]): LayerSplit {
  const out: LayerSplit = { live: [], pending: [], outdated: [], archived: [] };
  for (const n of [...notes].sort(newest)) {
    if (isLive(n)) out.live.push(n);
    else if (n.status === "pending") out.pending.push(n);
    else if (n.status === "outdated") out.outdated.push(n);
    else if (n.status === "archived") out.archived.push(n);
  }
  return out;
}

export interface Shelves {
  handover: MemoryNote | null;
  rules: MemoryNote[];
  procedures: MemoryNote[];
  facts: MemoryNote[];
  events: MemoryNote[];
}

/** Live notes on the layer's shelves, in the mockup's order: handover, rules, procedures, facts, events. */
export function shelvesOf(live: readonly MemoryNote[]): Shelves {
  const handovers = live.filter((n) => n.kind === "handover");
  return {
    handover: handovers[0] ?? null,
    rules: live.filter((n) => n.kind === "preference" || n.kind === "decision"),
    procedures: live.filter((n) => n.kind === "procedure"),
    facts: live.filter((n) => n.kind === "fact" || n.kind === "howto" || n.kind === "reference"),
    events: live.filter((n) => n.kind === "event"),
  };
}

export const KIND_ORDER: readonly MemoryKind[] = ["handover", "preference", "decision", "procedure", "howto", "fact", "reference", "event"];

/** The layer's kind bar: one segment per kind present, sized by count, broadest kind first. */
export function kindBar(live: readonly MemoryNote[]): Array<{ kind: MemoryKind; count: number }> {
  return KIND_ORDER.map((kind) => ({ kind, count: live.filter((n) => n.kind === kind).length })).filter((s) => s.count > 0);
}

export type HandoverTone = "now" | "waiting" | "paused" | "dont" | "other";

export interface HandoverColumn {
  title: string;
  tone: HandoverTone;
  lines: string[];
}

/**
 * A handover's level-2 sections as columns. Text before the first heading is
 * a column with no title. List markers are dropped; a column keeps its lines.
 */
export function parseHandover(body: string): HandoverColumn[] {
  const parts = body.split(/^##[ \t]+(.+?)[ \t]*$/m);
  const out: HandoverColumn[] = [];
  const lines = (text: string) =>
    text
      .split("\n")
      .map((l) => l.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim())
      .filter(Boolean);
  const intro = lines(parts[0] ?? "");
  if (intro.length) out.push({ title: "", tone: "other", lines: intro });
  for (let i = 1; i < parts.length; i += 2) {
    const title = parts[i].trim();
    const body = lines(parts[i + 1] ?? "");
    if (body.length) out.push({ title, tone: handoverTone(title), lines: body });
  }
  return out;
}

export function handoverTone(title: string): HandoverTone {
  const t = title.toLowerCase();
  if (/^(now|goal|current|in progress|doing)/.test(t)) return "now";
  if (/waiting|needs you|blocked on|open question/.test(t)) return "waiting";
  if (/paused|parked|later|on hold/.test(t)) return "paused";
  if (/^don'?t|avoid|never|leave alone/.test(t)) return "dont";
  return "other";
}

export type Learner =
  | { kind: "you" }
  | { kind: "agent"; terminal: string }
  | { kind: "curator"; runner: string }
  | { kind: "cli"; cli: string }
  | { kind: "unknown" };

export interface LearnedFrom {
  who: Learner;
  /** The task it was learned on, from its evidence. */
  task: { id: string; try: string } | null;
}

/** Who learned a note and on which task, from learnedBy, author and evidence. */
export function learnedFrom(note: Pick<MemoryNote, "learnedBy" | "author" | "native" | "evidence"> & { sources?: readonly string[] }): LearnedFrom {
  const by = note.learnedBy ?? "";
  let who: Learner = { kind: "unknown" };
  if (note.native) who = { kind: "cli", cli: note.native };
  else if (by === "you" || (!by && note.author === "you")) who = { kind: "you" };
  else if (by.startsWith("agent:")) who = { kind: "agent", terminal: by.slice(6) };
  else if (by.startsWith("curator:")) who = { kind: "curator", runner: by.slice(8) };
  else if (note.author.startsWith("terminal:")) who = { kind: "agent", terminal: note.author.slice(9) };
  // A note the curator saved on approval: author "curator", its runner in sources.
  else if (note.author === "curator") who = { kind: "curator", runner: note.sources?.find((x) => x.startsWith("runner:"))?.slice(7) ?? "agent" };
  let task: LearnedFrom["task"] = null;
  for (const ref of note.evidence ?? []) {
    const m = ref.match(/^(?:task|check):([^\s#]+)#([^\s#]+)$/);
    if (m) {
      task = { id: m[1], try: m[2] };
      break;
    }
  }
  return { who, task };
}

/** Each live note's outdated predecessors in the same layer: the "Replaced … Keep it" line. */
export function replacedBy(notes: readonly MemoryNote[]): Map<string, MemoryNote[]> {
  const out = new Map<string, MemoryNote[]>();
  for (const old of notes) {
    if (old.status !== "outdated" || !old.replacedBy) continue;
    const newer = notes.find((n) => n.name === old.replacedBy && n.scope === old.scope);
    if (!newer || !isLive(newer)) continue;
    out.set(newer.name, [...(out.get(newer.name) ?? []), old]);
  }
  return out;
}

export type BriefMark = "full" | "title" | "none";

/** What one agent was given, by "scope/name". Native CLI memory is left out: it isn't a layer. */
export function briefMarks(brief: LaunchBrief | null): Map<string, Exclude<BriefMark, "none">> {
  const out = new Map<string, Exclude<BriefMark, "none">>();
  for (const item of brief?.items ?? []) {
    if (item.native) continue;
    out.set(`${item.scope}/${item.name}`, item.listed ? "title" : "full");
  }
  return out;
}

export const markOf = (marks: Map<string, Exclude<BriefMark, "none">> | null, note: Pick<MemoryNote, "scope" | "name">): BriefMark | null =>
  marks ? (marks.get(noteKey(note)) ?? "none") : null;

/** How many of these agents were given each note (in full or by title). */
export function givenCounts(briefs: ReadonlyArray<LaunchBrief | null>): Map<string, number> {
  const out = new Map<string, number>();
  for (const brief of briefs) {
    const seen = new Set<string>();
    for (const item of brief?.items ?? []) {
      if (item.native) continue;
      const key = `${item.scope}/${item.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.set(key, (out.get(key) ?? 0) + 1);
    }
  }
  return out;
}

/** The eye banner's numbers: given in full, by title, and how many of those have gone outdated since. */
export function eyeSummary(brief: LaunchBrief, all: readonly MemoryNote[]): { full: number; title: number; goneOutdated: number } {
  const status = new Map(all.map((n) => [noteKey(n), n.status]));
  let full = 0;
  let title = 0;
  let goneOutdated = 0;
  for (const item of brief.items) {
    if (item.native) continue;
    if (item.listed) title += 1;
    else full += 1;
    if (status.get(`${item.scope}/${item.name}`) === "outdated") goneOutdated += 1;
  }
  return { full, title, goneOutdated };
}

/** Whether a note matches every word of a search, in its title, text or name. */
export function noteMatches(note: Pick<MemoryNote, "description" | "body" | "name">, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = `${note.description}\n${note.body}\n${note.name.replace(/-/g, " ")}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** A curator suggestion is on the shelf while it waits for the person or is being saved. */
const ON_SHELF = new Set<CuratorReviewItem["state"]>(["held", "applying", "undoing", "conflict"]);

/** The curator suggestions waiting to join one layer at the picked place. */
export function proposalsFor(items: readonly CuratorReviewItem[], scope: MemoryScope, place: PanelPlace): CuratorReviewItem[] {
  return items.filter((i) => {
    if (!ON_SHELF.has(i.state) || i.scope !== scope) return false;
    switch (scope) {
      case "you":
        return true;
      case "workdesk":
        return !!place.workdeskId && i.place.workdeskId === place.workdeskId;
      case "folder":
        return !!place.folder && i.place.folder === place.folder;
      case "worktree":
        return !!place.worktree && i.place.worktree === place.worktree;
    }
  });
}

/** How many curator suggestions wait for the person anywhere on the workdesk: the rail's dot. */
export const heldCount = (items: readonly CuratorReviewItem[]): number => items.filter((i) => i.state === "held").length;

/** Within one run, this suggestion's place and the run's size. */
export function runPosition(items: readonly CuratorReviewItem[], item: CuratorReviewItem): { index: number; of: number } {
  const run = items.filter((i) => i.batch === item.batch);
  return { index: run.findIndex((i) => i.item === item.item) + 1, of: run.length };
}

export type CuratorPill = "none" | "idle" | "busy" | "deferred" | "failed" | "blocked";

export function curatorPill(status: CuratorSetupStatus | null): CuratorPill {
  if (!status || status.choice.runner === "none") return "none";
  if (status.blocked) return "blocked";
  switch (status.curator.state) {
    case "busy":
      return "busy";
    case "deferred":
      return "deferred";
    case "failed":
      return "failed";
    default:
      return "idle";
  }
}

/** A branch's name from its worktree folder. */
export const branchName = (worktree: string): string => worktree.split(/[\\/]/).filter(Boolean).pop() ?? worktree;

export interface EventWords {
  proposed: (who: string) => string;
  admittedYou: string;
  admitted: (who: string) => string;
  rejected: string;
  edited: (v: number) => string;
  served: string;
  applied: string;
  outcomeOk: string;
  outcomeBad: string;
  recheck: string;
  archived: string;
  restored: string;
  restoredVersion: (from: number, to: number) => string;
  superseded: (by: string) => string;
  supersededInferred: (by: string) => string;
  forgotten: string;
  autoOn: string;
  autoOff: string;
  other: (type: string) => string;
}

/** One ledger event as a sentence; `nameOf` turns `by` into a person or agent name, `titleOf` a note name into its title. */
export function eventLine(e: LedgerEvent, w: EventWords, nameOf: (by: string) => string, titleOf: (name: string) => string): string {
  const replacement = typeof e.detail?.replacedBy === "string" ? (e.detail.replacedBy as string) : typeof e.detail?.by === "string" ? (e.detail.by as string) : "";
  switch (e.type) {
    case "proposed":
      return w.proposed(nameOf(e.by));
    case "admitted":
      return e.by === "you" ? w.admittedYou : w.admitted(nameOf(e.by));
    case "rejected":
      return w.rejected;
    case "edited":
      return w.edited(e.version);
    case "served":
      return w.served;
    case "applied":
      return w.applied;
    case "outcome":
      return e.detail?.ok === false ? w.outcomeBad : w.outcomeOk;
    case "recheck":
      return w.recheck;
    case "archived":
      return w.archived;
    case "restored":
      return typeof e.detail?.fromVersion === "number" ? w.restoredVersion(e.detail.fromVersion as number, e.version) : w.restored;
    case "superseded":
      return w.superseded(replacement ? titleOf(replacement) : "");
    case "superseded_inferred":
      return w.supersededInferred(replacement ? titleOf(replacement) : "");
    case "forgotten":
      return w.forgotten;
    case "auto-enabled":
      return w.autoOn;
    case "auto-disabled":
      return w.autoOff;
    default:
      return w.other(e.type);
  }
}

/** The timeline dot's colour class for an event. */
export function eventTone(type: LedgerEvent["type"]): "ok" | "need" | "edit" | "plain" {
  if (type === "admitted" || type === "restored" || type === "auto-enabled") return "ok";
  if (type === "superseded" || type === "superseded_inferred" || type === "recheck") return "need";
  if (type === "edited") return "edit";
  return "plain";
}

/** A procedure's steps, from its Steps section (or its whole body when it has none). */
export function procedureSteps(body: string): string[] {
  const m = body.match(/^##[ \t]+Steps[ \t]*$([\s\S]*?)(?=^##[ \t]|(?![\s\S]))/im);
  const text = m ? m[1] : body;
  return text
    .split("\n")
    .map((l) => l.match(/^\s*(?:\d+[.)]|[-*+])\s+(.+)$/)?.[1]?.trim() ?? "")
    .filter(Boolean);
}

/** A note's text without its markdown headings' noise, for a two-line preview. */
export function preview(body: string): string {
  return body
    .replace(/^#{1,6}[ \t]+/gm, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}
