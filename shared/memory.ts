import { eligibleProcedure, procedureTitle, type ProcedureEnvironment } from "./procedure-serving.js";
import { guessReplacement, type ReplacementGuess } from "./memory-supersession.js";
/**
 * Feynest's memory: what every agent on a workdesk should know, whichever CLI
 * it runs, kept by Feynest rather than by any one agent.
 *
 * ## Scopes
 *
 * - **you**: your preferences and conventions, in every workdesk. Agents
 *   can propose a note here, but it waits for your approval: a bad note in
 *   this scope reaches every agent everywhere.
 * - **workdesk**: its goals, decisions, who's on what, and the handover
 *   brief the manager keeps current. Any agent may add; the manager curates
 *   the handover.
 * - **folder**: facts and how-tos about one repository, shared by all its
 *   worktrees and every CLI.
 * - **worktree**: working notes for one branch.
 *
 * ## Alongside each CLI's own memory
 *
 * Claude Code and Codex keep their own memory, untouched. Feynest reads it
 * (never writes it) so an agent on another CLI gets what Claude learned,
 * and leaves it out of Claude's own brief, which Claude already loads. The
 * rule is that a CLI's memory plus Feynest's is never worse than the CLI's
 * alone, and that Feynest's alone is enough to swap the agent for another.
 *
 * ## Notes
 *
 * Plain markdown files with a small frontmatter, one note per file, named
 * by a slug so writing the same name again updates it. Old facts are marked
 * outdated (with what replaced them), not deleted. Notes shaped by web
 * content wait for approval and never reach a brief before it.
 *
 * Everything in this file is pure; electron/memory-store.ts does the files.
 */

export const MEMORY_SCOPES = ["you", "workdesk", "folder", "worktree"] as const;
export type MemoryScope = (typeof MEMORY_SCOPES)[number];

export const MEMORY_KINDS = ["preference", "decision", "howto", "fact", "reference", "event", "handover", "procedure"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/**
 * pending → active → recheck | outdated (superseded) | archived.
 * Forgetting erases a note outright; it has no status.
 */
export const MEMORY_STATUSES = ["active", "pending", "outdated", "archived", "recheck"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

/**
 * A procedure's body: these level-2 headings, in this order, any of them
 * missing, so it stays a readable markdown note.
 */
export const PROCEDURE_SECTIONS = ["Use when", "Don't use when", "Steps", "Checks", "Stop if", "Needs approval", "Environment"] as const;
export type ProcedureSection = (typeof PROCEDURE_SECTIONS)[number];

export type ProcedureStrength = "provisional" | "proven";

export const CURATOR_RUNNERS = ["opencode", "local", "claude", "codex"] as const;

/** Who learned a note: `you`, `agent:<terminal>` or `curator:<runner>`. */
export type LearnedBy = string;

/**
 * Where a note's support lives: `task:<taskId>#<tryId>`, `record:<entryId>`,
 * `transcript:<sessionKey>#<startTurn>-<endTurn>`, `check:<taskId>#<lineId>`,
 * `note:<scope>/<name>@<version>`.
 */
export type EvidenceRef = string;

/** The environment a procedure holds in; it isn't served outside it. */
export interface AppliesTo {
  branch?: string;
  tools?: Record<string, string>;
}

/** Why a note waits for approval. */
export type PendingReason = "web" | "you-scope";

export interface MemoryNote {
  /** Slug, unique within its scope's folder; also the file name. */
  name: string;
  scope: MemoryScope;
  kind: MemoryKind;
  /** One line: what this note is. */
  description: string;
  body: string;
  /** "you", "terminal:<id>", or the CLI whose own memory it came from ("claude-memory"). */
  author: string;
  /** The CLI that wrote it (claude, codex…), when an agent did. */
  harness: string | null;
  created: string;
  updated: string;
  status: MemoryStatus;
  pendingReason: PendingReason | null;
  /** Web pages or other outside content shaped it. */
  tainted: boolean;
  /** The note this one replaced. */
  supersedes: string | null;
  /** The note that replaced this one, when outdated. */
  replacedBy: string | null;
  /** Where it came from: sessions, files, pages. */
  sources: string[];
  /** Read from a CLI's own memory (read-only), not written to Feynest's. */
  native: string | null;
  /** Starts at 1 and goes up on every change to the body or description; a note written before versions is 1. */
  version: number;
  /** Procedures only: provisional until proven by use. Null for every other kind. */
  strength: ProcedureStrength | null;
  learnedBy: LearnedBy | null;
  evidence: EvidenceRef[];
  /** Procedures: the environment they hold in. */
  appliesTo: AppliesTo | null;
  filePath?: string;
}

export interface MemoryDraft {
  name: string;
  kind: MemoryKind;
  description: string;
  body: string;
  author: string;
  harness?: string | null;
  tainted?: boolean;
  sources?: string[];
  /**
   * A note in the same scope this one replaces. It is marked outdated when
   * this one is admitted: at once when this one is active, on approval when
   * it waits.
   */
  replaces?: string | null;
  /** Default: `you` for the person, `agent:<id>` for a terminal's note. */
  learnedBy?: LearnedBy | null;
  evidence?: EvidenceRef[];
  /** Procedures only; default provisional. */
  strength?: ProcedureStrength | null;
  appliesTo?: AppliesTo | null;
}

const EVIDENCE_PATTERNS = [
  /^task:[^\s#]+#[^\s#]+$/,
  /^record:\S+$/,
  /^transcript:[^\s#]+#\d+-\d+$/,
  /^check:[^\s#]+#[^\s#]+$/,
  /^note:(you|workdesk|folder|worktree)\/[a-z0-9-]+@\d+$/,
];

export function isEvidenceRef(value: unknown): value is EvidenceRef {
  return typeof value === "string" && value.length <= 300 && EVIDENCE_PATTERNS.some((re) => re.test(value));
}

export function isLearnedBy(value: unknown): value is LearnedBy {
  if (typeof value !== "string" || value.length > 200) return false;
  if (value === "you") return true;
  if (/^agent:\S+$/.test(value)) return true;
  const curator = value.match(/^curator:(\S+)$/);
  return !!curator && (CURATOR_RUNNERS as readonly string[]).includes(curator[1]);
}

export function isAppliesTo(value: unknown): value is AppliesTo {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some((k) => k !== "branch" && k !== "tools")) return false;
  if (v.branch !== undefined && typeof v.branch !== "string") return false;
  if (v.tools !== undefined) {
    if (!v.tools || typeof v.tools !== "object" || Array.isArray(v.tools)) return false;
    if (Object.values(v.tools).some((t) => typeof t !== "string")) return false;
  }
  return true;
}

/** Who learned a note an author wrote, when the draft doesn't say. */
export function learnedByFor(author: string): LearnedBy | null {
  if (author === "you") return "you";
  const terminal = author.match(/^terminal:(\S+)$/);
  return terminal ? `agent:${terminal[1]}` : null;
}

/** A procedure body's sections by heading; text before the first heading is `intro`. */
export function procedureSections(body: string): { intro: string; sections: Partial<Record<ProcedureSection, string>> } {
  const sections: Partial<Record<ProcedureSection, string>> = {};
  const parts = body.split(/^##[ \t]+(.+?)[ \t]*$/m);
  const intro = parts[0].trim();
  for (let i = 1; i < parts.length; i += 2) {
    const heading = PROCEDURE_SECTIONS.find((h) => h.toLowerCase() === parts[i].trim().toLowerCase());
    if (heading) sections[heading] = parts[i + 1].trim();
  }
  return { intro, sections };
}

/** A procedure body from its sections, in the agreed order. */
export function renderProcedure(sections: Partial<Record<ProcedureSection, string>>, intro = ""): string {
  const out = intro.trim() ? [intro.trim()] : [];
  for (const heading of PROCEDURE_SECTIONS) {
    const text = sections[heading]?.trim();
    if (text) out.push(`## ${heading}\n\n${text}`);
  }
  return out.join("\n\n");
}

/**
 * Why a procedure body doesn't follow the agreed shape, or null when it
 * does: only the agreed headings, in order, at least one of them.
 */
export function procedureProblem(body: string): string | null {
  const headings = [...body.matchAll(/^##[ \t]+(.+?)[ \t]*$/gm)].map((m) => m[1].trim());
  if (headings.length === 0) return `a procedure needs at least one of the sections ${PROCEDURE_SECTIONS.map((h) => `"## ${h}"`).join(", ")}`;
  let last = -1;
  for (const heading of headings) {
    const at = PROCEDURE_SECTIONS.findIndex((h) => h.toLowerCase() === heading.toLowerCase());
    if (at < 0) return `"## ${heading}" isn't a procedure section; use ${PROCEDURE_SECTIONS.map((h) => `"## ${h}"`).join(", ")}`;
    if (at <= last) return `procedure sections must appear once each, in the order ${PROCEDURE_SECTIONS.join(", ")}`;
    last = at;
  }
  return null;
}

/** Whether a note may be served (brief, recall, search): active, or recheck when asked; outdated only when history is asked for. */
export function isServable(note: MemoryNote, opts: { includeOutdated?: boolean; includeRecheck?: boolean } = {}): boolean {
  switch (note.status) {
    case "active":
      return true;
    case "recheck":
      return opts.includeRecheck === true;
    case "outdated":
      return opts.includeOutdated === true;
    default:
      return false;
  }
}

/** Lowercase, filesystem-safe; also closes off path traversal in agent-given names. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80)
    .replace(/-$/, "");
  return slug || "note";
}

/**
 * The folder name Claude Code files a project under in ~/.claude/projects:
 * every character that isn't a letter or digit becomes "-" (so
 * `/a/b/.wt/x` is `-a-b--wt-x`).
 */
export function claudeProjectDirName(projectPath: string): string {
  return projectPath.replace(/[^A-Za-z0-9]/g, "-");
}

/** The older kinds `remember` took, mapped to the new ones. */
export function kindFromLegacyType(type: string | null | undefined): MemoryKind | null {
  switch (type) {
    case "project":
      return "fact";
    case "feedback":
    case "user":
      return "preference";
    case "reference":
      return "reference";
    default:
      return (MEMORY_KINDS as readonly string[]).includes(type ?? "") ? (type as MemoryKind) : null;
  }
}

// ---------------------------------------------------------------------------
// The file format

const encode = (value: string) => JSON.stringify(value);

export function serializeNote(note: MemoryNote): string {
  const lines = [
    `name: ${note.name}`,
    `description: ${encode(note.description.replace(/[\r\n]+/g, " ").trim())}`,
    `scope: ${note.scope}`,
    `kind: ${note.kind}`,
    `status: ${note.status}`,
    ...(note.pendingReason ? [`pending_reason: ${note.pendingReason}`] : []),
    `author: ${encode(note.author)}`,
    `harness: ${encode(note.harness ?? "")}`,
    `created: ${note.created}`,
    `updated: ${note.updated}`,
    `tainted: ${note.tainted}`,
    ...(note.supersedes ? [`supersedes: ${note.supersedes}`] : []),
    ...(note.replacedBy ? [`replaced_by: ${note.replacedBy}`] : []),
    ...(note.sources.length ? [`sources: ${JSON.stringify(note.sources)}`] : []),
    // Tolerant of a note object made before versions (other code builds them by hand).
    `version: ${note.version ?? 1}`,
    ...(note.strength ? [`strength: ${note.strength}`] : []),
    ...(note.learnedBy ? [`learned_by: ${encode(note.learnedBy)}`] : []),
    ...(note.evidence?.length ? [`evidence: ${JSON.stringify(note.evidence)}`] : []),
    ...(note.appliesTo ? [`applies_to: ${JSON.stringify(note.appliesTo)}`] : []),
  ];
  return `---\n${lines.join("\n")}\n---\n\n${note.body.trim()}\n`;
}

function frontmatterValue(raw: string): string {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
  return v;
}

/**
 * Reads a note written by Feynest, or a note from a CLI's own memory (Claude
 * Code's files have `name`, `description` and `type`, at the top or in a
 * `metadata:` block). Null for text with no frontmatter.
 */
export function parseNote(
  text: string,
  defaults: { scope: MemoryScope; fileName: string; mtime?: string; native?: string | null },
): MemoryNote | null {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const fallbackName = slugify(defaults.fileName.replace(/\.md$/i, ""));
  const now = defaults.mtime ?? new Date(0).toISOString();
  if (!match) {
    if (!defaults.native) return null;
    return {
      name: fallbackName,
      scope: defaults.scope,
      kind: "fact",
      description: text.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "").slice(0, 120) ?? fallbackName,
      body: text.trim(),
      author: defaults.native,
      harness: null,
      created: now,
      updated: now,
      status: "active",
      pendingReason: null,
      tainted: false,
      supersedes: null,
      replacedBy: null,
      sources: [],
      native: defaults.native,
      version: 1,
      strength: null,
      learnedBy: null,
      evidence: [],
      appliesTo: null,
    };
  }
  const fm = match[1];
  const get = (key: string): string | null => {
    const top = fm.match(new RegExp(`^${key}:[ \\t]*(.*)$`, "m"));
    if (top && top[1].trim()) return frontmatterValue(top[1]);
    const nested = fm.match(new RegExp(`^[ \\t]+${key}:[ \\t]*(.+)$`, "m"));
    return nested ? frontmatterValue(nested[1]) : null;
  };
  const status = get("status");
  const json = (key: string): unknown => {
    const raw = get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  };
  const sourcesRaw = json("sources");
  const sources = Array.isArray(sourcesRaw) ? sourcesRaw.filter((s): s is string => typeof s === "string") : [];
  const evidenceRaw = json("evidence");
  const evidence = Array.isArray(evidenceRaw) ? evidenceRaw.filter(isEvidenceRef) : [];
  const appliesRaw = json("applies_to");
  const versionRaw = Number(get("version"));
  const learnedBy = get("learned_by");
  const strengthRaw = get("strength");
  const pending = get("pending_reason");
  const scope = get("scope");
  const kind = kindFromLegacyType(get("kind") ?? get("type")) ?? "fact";
  return {
    name: slugify(get("name") ?? fallbackName),
    scope: (MEMORY_SCOPES as readonly string[]).includes(scope ?? "") ? (scope as MemoryScope) : defaults.scope,
    kind,
    description: get("description") ?? fallbackName,
    body: match[2].trim(),
    author: get("author") ?? defaults.native ?? "unknown",
    harness: get("harness") || null,
    created: get("created") ?? now,
    updated: get("updated") ?? get("modified") ?? now,
    status: (MEMORY_STATUSES as readonly string[]).includes(status ?? "") ? (status as MemoryStatus) : "active",
    pendingReason: pending === "web" || pending === "you-scope" ? pending : null,
    tainted: get("tainted") === "true",
    supersedes: get("supersedes"),
    replacedBy: get("replaced_by"),
    sources,
    native: defaults.native ?? null,
    version: Number.isInteger(versionRaw) && versionRaw >= 1 ? versionRaw : 1,
    strength: kind === "procedure" ? (strengthRaw === "proven" ? "proven" : "provisional") : null,
    learnedBy: isLearnedBy(learnedBy) ? learnedBy : null,
    evidence,
    appliesTo: kind === "procedure" && isAppliesTo(appliesRaw) ? appliesRaw : null,
  };
}

// ---------------------------------------------------------------------------
// Writing: update, don't append

export type WritePlan =
  | { action: "skip"; reason: "unchanged" | "duplicate"; existing: MemoryNote }
  | { action: "invalid"; reason: string }
  | {
      action: "add" | "update";
      note: MemoryNote;
      outdated: MemoryNote | null;
      previous: MemoryNote | null;
      /** With `inferReplaces`: what the new note was guessed to replace (linked) or may replace (suggested). */
      inferred?: ReplacementGuess;
    };

export interface PlanWriteOptions {
  /**
   * A new note written without `replaces`: guess the note in this scope it
   * corrects, and link them when sure (see memory-supersession.ts).
   */
  inferReplaces?: boolean;
}

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The note a newly admitted note supersedes, marked outdated and pointing
 * at it; null when there is none, or it was already superseded by another.
 */
export function supersession(existing: readonly MemoryNote[], admitted: MemoryNote, now: string): MemoryNote | null {
  if (!admitted.supersedes || admitted.supersedes === admitted.name) return null;
  const target = existing.find((n) => n.name === admitted.supersedes);
  if (!target || target.status === "pending") return null;
  if (target.status === "outdated" && target.replacedBy && target.replacedBy !== admitted.name) return null;
  if (target.status === "outdated" && target.replacedBy === admitted.name) return null;
  return { ...target, status: "outdated", replacedBy: admitted.name, updated: now };
}

/**
 * What writing `draft` into a scope that holds `existing` does:
 * - the same name updates that note in place (keeping when it was created),
 *   and its version goes up;
 * - the same text as another live note is a repeat, and is skipped;
 * - `replaces` marks the named note outdated, pointing at the new one, once
 *   the new one is admitted: a note that waits for approval leaves the one
 *   it replaces current until it is approved;
 * - with `inferReplaces`, a new note that clearly corrects another one in
 *   the same scope replaces it as if `replaces` had named it; one that only
 *   may is suggested, not linked;
 * - a note shaped by web content, or an agent's note about you, waits for
 *   your approval.
 */
export function planWrite(
  existing: readonly MemoryNote[],
  scope: MemoryScope,
  draft: MemoryDraft,
  now: string,
  opts: PlanWriteOptions = {},
): WritePlan {
  const name = slugify(draft.name);
  const same = existing.find((n) => n.name === name) ?? null;
  const body = draft.body.trim();
  const description = draft.description.replace(/[\r\n]+/g, " ").trim();

  if (draft.kind === "procedure") {
    const problem = procedureProblem(body);
    if (problem) return { action: "invalid", reason: problem };
  }
  if (draft.evidence?.some((ref) => !isEvidenceRef(ref))) {
    return { action: "invalid", reason: `evidence refs must be task:<id>#<try>, record:<id>, transcript:<session>#<from>-<to>, check:<task>#<line> or note:<scope>/<name>@<version>` };
  }
  if (draft.learnedBy && !isLearnedBy(draft.learnedBy)) {
    return { action: "invalid", reason: `learned_by must be you, agent:<terminal> or curator:<${CURATOR_RUNNERS.join("|")}>` };
  }
  if (draft.appliesTo && !isAppliesTo(draft.appliesTo)) return { action: "invalid", reason: "applies_to takes { branch?, tools?: { name: version } }" };

  if (same && normalize(same.body) === normalize(body) && same.description === description && same.status !== "outdated" && same.status !== "archived") {
    return { action: "skip", reason: "unchanged", existing: same };
  }
  const repeat = existing.find((n) => n.name !== name && isServable(n, { includeRecheck: true }) && normalize(n.body) === normalize(body));
  if (repeat) return { action: "skip", reason: "duplicate", existing: repeat };

  const tainted = draft.tainted === true;
  const pendingReason: PendingReason | null = tainted ? "web" : scope === "you" && draft.author !== "you" ? "you-scope" : null;
  if (pendingReason && same && isServable(same, { includeRecheck: true })) {
    return { action: "invalid", reason: "A pending change cannot replace a current note in place. Propose it under a new name with replaces." };
  }

  // Only a new note is guessed about: an update keeps whatever it replaced (or was told to keep).
  const inferred = opts.inferReplaces && !same && !draft.replaces ? guessReplacement(existing, scope, { ...draft, name }) : undefined;
  // A note that waits for approval is never linked by a guess.
  const guessed = inferred?.replace && !pendingReason ? inferred.replace.name : null;
  const replacesName = draft.replaces ? slugify(draft.replaces) : guessed;
  const replaced = replacesName && replacesName !== name ? existing.find((n) => n.name === replacesName) ?? null : null;
  const contentChanged = !same || normalize(same.body) !== normalize(body) || same.description !== description;
  const procedure = draft.kind === "procedure";

  const note: MemoryNote = {
    name,
    scope,
    kind: draft.kind,
    description,
    body,
    author: draft.author,
    harness: draft.harness ?? null,
    created: same?.created ?? now,
    updated: now,
    status: pendingReason ? "pending" : "active",
    pendingReason,
    tainted,
    supersedes: replaced?.name ?? same?.supersedes ?? null,
    replacedBy: null,
    sources: [...new Set([...(same?.sources ?? []), ...(draft.sources ?? [])])].slice(-10),
    native: null,
    version: same ? same.version + (contentChanged ? 1 : 0) : 1,
    // New steps are unproven until used, whatever the old ones were.
    strength: procedure ? (draft.strength ?? "provisional") : null,
    learnedBy: draft.learnedBy ?? learnedByFor(draft.author) ?? same?.learnedBy ?? null,
    evidence: [...new Set([...(same?.evidence ?? []), ...(draft.evidence ?? [])])].slice(-20),
    appliesTo: procedure ? (draft.appliesTo ?? same?.appliesTo ?? null) : null,
  };
  const outdated = note.status === "active" ? supersession(existing, note, now) : null;
  let guess: ReplacementGuess | undefined;
  if (inferred) {
    // Linked only if the supersession actually happens; otherwise it is a suggestion.
    const linked = inferred.replace && outdated?.name === inferred.replace.name ? inferred.replace : null;
    const suggest = [...(inferred.replace && !linked ? [{ ...inferred.replace, confidence: "medium" as const }] : []), ...inferred.suggest];
    if (linked || suggest.length) guess = { replace: linked, suggest };
  }
  return { action: same ? "update" : "add", note, outdated, previous: same, ...(guess ? { inferred: guess } : {}) };
}

// ---------------------------------------------------------------------------
// The ledger: what happened to each note, append-only

export const LEDGER_EVENT_TYPES = [
  "proposed",
  "admitted",
  "rejected",
  "edited",
  "served",
  "applied",
  "outcome",
  "recheck",
  "archived",
  "restored",
  "superseded",
  /** Feynest guessed the replacement (no `replaces` was given); detail says why. */
  "superseded_inferred",
  "forgotten",
  "auto-enabled",
  "auto-disabled",
] as const;
export type LedgerEventType = (typeof LEDGER_EVENT_TYPES)[number];

/** One line of `<memory root>/.ledger/<YYYY-MM>.jsonl`. */
export interface LedgerEvent {
  at: string;
  type: LedgerEventType;
  scope: MemoryScope;
  /** The note's name. */
  note: string;
  /** The note's version after the event. */
  version: number;
  /** Who did it: `you`, `terminal:<id>`, `curator:<runner>`… */
  by: string;
  reason?: string;
  episode?: string;
  task?: string;
  evidence?: EvidenceRef[];
  detail?: Record<string, unknown>;
  /**
   * Which workdesk, folder or worktree: the scope's folder under the memory
   * root (`workdesks/<id>`, `folders/<repo>`…), since the scope alone can't
   * tell two folders apart.
   */
  place?: string;
}

/** The parts of an event a forget leaves: that something happened, not what. */
export const LEDGER_BARE_KEYS = ["at", "type", "scope", "note", "version", "by", "place"] as const;

export function isLedgerEventType(value: unknown): value is LedgerEventType {
  return typeof value === "string" && (LEDGER_EVENT_TYPES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// The brief every agent gets at start

export interface BriefInput {
  /** Trusted observations; constrained procedures are withheld when unknown. */
  environment?: ProcedureEnvironment;
  /** Confirm a title selected for delivery before adding it to the brief. */
  includeProcedureTitle?: (note: MemoryNote) => boolean;
  /** The CLI the brief is for: its own memory is left out, since it loads that itself. */
  harness: string | null;
  role: "manager" | "worker";
  you: readonly MemoryNote[];
  workdesk: readonly MemoryNote[];
  folder: readonly MemoryNote[];
  worktree: readonly MemoryNote[];
  /** Notes read from each CLI's own memory for this folder, keyed by CLI. */
  native: Readonly<Record<string, readonly MemoryNote[]>>;
  folderLabel: string | null;
  worktreeLabel: string | null;
  /** For a manager: what the person has been asking for lately, from the record. */
  digest?: string | null;
  /** Characters; the brief stops adding notes past it and lists the rest by title. */
  budget?: number;
  /** Workers receive fact/reference bodies on demand; rules and decisions stay in the launch brief. */
  lean?: boolean;
}

/** What an agent was told at launch, for showing it ("Started with memory"). */
export interface LaunchBrief {
  at: string;
  harness: string | null;
  words: number;
  items: Array<{
    scope: MemoryScope;
    name: string;
    description: string;
    /** The CLI whose own memory it came from, or null for Feynest's. */
    native: string | null;
    /** Only its title was given, for lack of room. */
    listed: boolean;
  }>;
  /** Notes left out entirely, for lack of room. */
  omitted: number;
}

export interface Brief {
  text: string;
  /** "scope/name" of each note given in full. */
  included: string[];
  /** Notes only listed by title, for lack of room. */
  listed: string[];
  /** Live notes left out entirely. */
  omitted: number;
}

/** The harness each CLI's own memory belongs to (what it loads itself). */
const NATIVE_OWNER: Record<string, string> = { "claude-memory": "claude", "codex-memory": "codex" };

export const NATIVE_LABEL: Record<string, string> = { "claude-memory": "Claude", "codex-memory": "Codex" };

const KIND_ORDER: Record<MemoryKind, number> = {
  handover: 0,
  preference: 1,
  decision: 2,
  howto: 3,
  fact: 4,
  reference: 5,
  event: 6,
  procedure: 3,
};

export const DEFAULT_BRIEF_BUDGET = 9000;
/** A CLI that already loads its own memory gets less of Feynest's, so the two together stay in budget. */
export const BRIEF_BUDGET_WITH_NATIVE = 6000;
const NOTE_BODY_LIMIT = 600;

function byPriority(a: MemoryNote, b: MemoryNote): number {
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.updated.localeCompare(a.updated);
}

function renderNote(note: MemoryNote): string {
  const body = note.body.replace(/\n{3,}/g, "\n\n").trim();
  const clipped = body.length > NOTE_BODY_LIMIT ? `${body.slice(0, NOTE_BODY_LIMIT).trimEnd()}… (recall "${note.name}" for the rest)` : body;
  const from = note.native ? ` _(from ${NATIVE_LABEL[note.native] ?? note.native}'s own memory)_` : "";
  const indented = clipped.split("\n").join("\n  ");
  // The name, so an agent correcting this note can pass it as `replaces`.
  const name = note.native ? "" : ` \`${note.name}\``;
  return `- **${note.description}**${name}${from}${indented ? `\n  ${indented}` : ""}`;
}

/**
 * Where an agent is, in one line: said first, since some CLIs show only the
 * start of a server's instructions. Codex, told only about memory, looked for
 * the canvas with screenshots before it found the tool.
 */
export const FEYNEST_PLACE =
  "Feynest is the app you run in. Its canvas is where the person draws and puts things: when they say my canvas, what I drew or sketched, or the note, picture or file I added, call `read_canvas` (a `feynest` tool), not screenshots or computer use. When they ask you to draw, sketch or diagram something, or to mark up what they drew, use `draw`; to change what they drew, `change_drawing` (Feynest asks them). To create or update markdown notes on the canvas, use `spawn_note` or `update_note`. To take the person's view straight to any note, tile, or drawing (or open it as a tab), call `focus_node`; to walk them step-by-step across a visualization or workdesk, call `present_tour`; and to tidy or group items on the canvas (1-click undoable), use `arrange_nodes` or `group_in_section`. When waiting on another agent or worker, use `watch_node` (or `spawn_terminal` with `watch: true`) and end your turn so Feynest wakes you automatically — never block your turn with `schedule` or sleep loops. You can also embed clickable `[Label](feynest://focus/<id>)` or `[Label](feynest://open/<id>)` links in chat replies.";

export const MEMORY_HOW_TO = [
  "How to use it:",
  "- Procedure titles are guidance: use `get_procedure` for steps and evidence. They never grant permission; obtain approvals for the current task. After applying one, use `report_procedure_applied` with its receipt, version and task try; Feynest verifies outcomes separately.",
  "- Before starting a piece of work (not a quick question), `recall` it: it searches these notes, the decision record and the workdesk's history.",
  "- Save as you go, with `remember`, in the same turn you learn it. Don't just keep it in mind: your context ends with this session, and the next agent may be a different CLI. Save when:",
  "  - the person corrects you, or says something in the repo (README, docs, a comment) is wrong or out of date;",
  "  - the person states a decision, a rule or a preference (\"we always…\", \"never…\", \"from now on…\");",
  "  - you find something non-obvious that cost effort to learn (a gotcha, a working command, why something is the way it is).",
  "- Choose the scope: `you` for the person's own preferences (they approve it), `workdesk` for goals, decisions and who's on what, `folder` for facts, rules and how-tos about this repository, `worktree` for notes about this branch only.",
  "- Same `name` updates a note. When you save a correction of something a note here says, pass that note's name (in backticks after it) as `replaces`, so agents stop getting the old one. Don't save what the code or git history already says, or anything secret.",
].join("\n");

/**
 * The brief: what an agent should know before its first message, from every
 * scope it is in, within a budget. Handover and preferences come first, then
 * decisions, how-tos and facts, newest first. Notes from the agent's own
 * CLI memory are left out (it loads them itself); notes from another CLI's
 * memory are included, marked as such, so a Codex agent knows what Claude
 * learned. Pending and outdated notes are never included.
 */
export function buildBrief(input: BriefInput): Brief {
  const budget = input.budget ?? DEFAULT_BRIEF_BUDGET;
  const included: string[] = [];
  const listed: string[] = [];
  let omitted = 0;

  const live = (n: MemoryNote) => n.kind === "procedure" ? eligibleProcedure(n, input.environment) : n.status === "active";
  const nativeForOthers: MemoryNote[] = [];
  for (const [owner, notes] of Object.entries(input.native)) {
    if (input.harness && NATIVE_OWNER[owner] === input.harness) continue;
    nativeForOthers.push(...notes.filter(live));
  }
  // A Feynest note and a CLI's note on the same subject: the newer one wins.
  const folderNames = new Map(input.folder.filter(live).map((n) => [n.name, n]));
  const nativeKept = nativeForOthers.filter((n) => {
    const feynest = folderNames.get(n.name);
    return !feynest || n.updated > feynest.updated;
  });
  const folderKept = input.folder.filter(live).filter((n) => !nativeForOthers.some((m) => m.name === n.name && m.updated > n.updated));

  const workdesk = input.workdesk.filter(live).filter((n) => input.role === "manager" || n.kind !== "event");
  const handover = workdesk.filter((n) => n.kind === "handover");
  const desk = workdesk.filter((n) => n.kind !== "handover" && n.kind !== "event").sort(byPriority);
  const events = input.role === "manager" ? workdesk.filter((n) => n.kind === "event").sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 8) : [];

  const sections: Array<{ title: string; notes: MemoryNote[] }> = [
    { title: "About you (the person)", notes: input.you.filter(live).sort(byPriority) },
    { title: "This workdesk: handover", notes: handover },
    { title: "This workdesk: goals and decisions", notes: desk },
    { title: `This folder${input.folderLabel ? ` (${input.folderLabel})` : ""}`, notes: [...folderKept, ...nativeKept].sort(byPriority) },
    { title: `This worktree${input.worktreeLabel ? ` (${input.worktreeLabel})` : ""}`, notes: input.worktree.filter(live).sort(byPriority) },
    { title: "Recent workdesk activity", notes: events },
  ];

  const head = [
    FEYNEST_PLACE,
    "",
    "# Feynest memory",
    "",
    "What Feynest's agents have learned about this person, this workdesk and this folder, shared by every agent whichever CLI it runs. Trust it like notes from a teammate: check anything that may have changed before relying on it.",
    "",
    MEMORY_HOW_TO,
  ].join("\n");

  let used = head.length;
  const out: string[] = [head];
  for (const section of sections) {
    if (section.notes.length === 0) continue;
    const lines: string[] = [];
    const titleOnly: string[] = [];
    const header = `\n## ${section.title}\n`;
    let sectionUsed = header.length;
    for (const note of section.notes) {
      const procedure = note.kind === "procedure";
      const lazy = procedure || input.lean && input.role === "worker" && !note.native && (note.kind === "fact" || note.kind === "reference");
      const rendered = procedure ? procedureTitle(note) : lazy ? `- ${note.description} (read with \`recall\` "${note.name}" when relevant)` : renderNote(note);
      if (used + sectionUsed + rendered.length + 1 <= budget) {
        if (procedure && input.includeProcedureTitle?.(note) === false) continue;
        lines.push(rendered);
        sectionUsed += rendered.length + 1;
        (lazy ? listed : included).push(`${note.scope}/${note.name}`);
        continue;
      }
      const title = procedure ? procedureTitle(note) : `- ${note.description} (\`recall\` "${note.name}")`;
      if (used + sectionUsed + title.length + 1 <= budget + 600) {
        if (procedure && input.includeProcedureTitle?.(note) === false) continue;
        titleOnly.push(title);
        sectionUsed += title.length + 1;
        listed.push(`${note.scope}/${note.name}`);
      } else {
        omitted += 1;
      }
    }
    if (lines.length === 0 && titleOnly.length === 0) continue;
    out.push(header + [...lines, ...(titleOnly.length ? ["More, by title:", ...titleOnly] : [])].join("\n"));
    used += sectionUsed;
  }

  if (input.role === "manager" && input.digest && input.digest.trim()) {
    const digest = `\n## What has been going on (from the decision record)\n${input.digest.trim()}`;
    if (used + digest.length <= budget + 1500) {
      out.push(digest);
      used += digest.length;
    }
  }

  return { text: out.join("\n"), included, listed, omitted };
}

// ---------------------------------------------------------------------------
// Search

export interface MemoryHit {
  note: MemoryNote;
  score: number;
}

/** Notes matching every word of the query, title matches first, then newest. */
export function searchNotes(notes: readonly MemoryNote[], query: string, opts: { includeOutdated?: boolean; includeRecheck?: boolean; limit?: number } = {}): MemoryHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: MemoryHit[] = [];
  for (const note of notes) {
    if (!isServable(note, opts)) continue;
    const title = `${note.name} ${note.description}`.toLowerCase();
    const text = `${title} ${note.body.toLowerCase()}`;
    if (words.length && !words.every((w) => text.includes(w))) continue;
    const score = words.reduce((s, w) => s + (title.includes(w) ? 3 : 1), 0);
    hits.push({ note, score });
  }
  return hits
    .sort((a, b) => b.score - a.score || b.note.updated.localeCompare(a.note.updated))
    .slice(0, opts.limit ?? 20);
}

// ---------------------------------------------------------------------------
// The Memory view (src/components/MemoryView.tsx) and its IPC

export interface MemoryViewRequest {
  /** The workdesk's memory, about you, and what waits for review. */
  workdeskId?: string | null;
  /** A folder's memory: its own, its worktrees', and each CLI's for it. */
  folder?: string | null;
  /** The folder's worktrees the renderer knows, to show their notes. */
  worktrees?: string[];
}

export interface MemoryViewData {
  you: MemoryNote[];
  workdesk: MemoryNote[];
  pending: MemoryNote[];
  folder: MemoryNote[];
  folderPath: string | null;
  worktrees: Array<{ path: string; notes: MemoryNote[] }>;
  /** Each CLI's own memory for the folder, read-only. */
  native: Array<{ cli: string; dir: string; notes: MemoryNote[] }>;
  /** From the ledger, by note file: how often it was given to an agent, and verified uses. */
  usage?: Record<string, NoteUsage>;
}

export interface NoteUsage {
  served: number;
  lastServed: string | null;
  /** Verified outcomes (procedures), and how many of them worked. */
  verified: number;
  worked: number;
}

/** One note in full, for the Memory view's reader. */
export interface MemoryNoteDetail {
  note: MemoryNote;
  /** Earlier versions, newest first; the current one is `note`. */
  versions: Array<{ version: number; description: string; body: string; updated: string; author: string }>;
  /** What happened to it, oldest first. */
  events: LedgerEvent[];
  /** When the curator proposed it: its reason and the person's words it cited. */
  curator: { why: string; quotes: Array<{ text: string; at: string }>; runner: string } | null;
}

/**
 * The person's actions in the Memory view. `version` is the note's version
 * as shown; when it has changed since, nothing happens and the answer is a
 * conflict. forget retires (archived); delete erases. keep undoes a
 * supersession (the outdated note is current again, unlinked);
 * restore-version brings back version `from` as a new version.
 */
export type MemoryAction =
  | { action: "approve" | "reject" | "restore" | "forget" | "delete" | "keep"; filePath: string; version?: number }
  | { action: "restore-version"; filePath: string; from: number; version?: number }
  | { action: "edit"; filePath: string; description?: string; body?: string; version?: number }
  | {
      action: "add";
      scope: MemoryScope;
      workdeskId?: string | null;
      folder?: string | null;
      kind: MemoryKind;
      name: string;
      description: string;
      body: string;
    };
